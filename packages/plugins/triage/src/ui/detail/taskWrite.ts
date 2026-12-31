import * as React from 'react';
import type { TriageDetailRefresh } from './useTriagePostMutationRow.js';
import { PluginError, type JsonValue, type PluginEphemeralSharedScope } from '@happier-dev/plugin-sdk';
import { pluginJsonValuesEqual, projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { usePluginHostApi, usePluginUiEphemeralSharedScope } from '@happier-dev/plugin-ui';
import type { PluginUiActionControlExecution, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import type { PluginActionInputById, PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { mergeAbortSignals } from '@happier-dev/plugin-sdk/async';
import { TriageTaskWriteResultV1Schema, type TriageTaskWriteResultV1, type TriageEntryRefV1,
  type TriageEntryStateV1, type TriageTaskCapabilitiesV1, type TriageTaskFieldsV1 } from '@happier-dev/triage-protocol/v1';
import { TRIAGE_TASKS_CREATE_ACTION_LOCAL_ID_V1, TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1,
  TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1, TriageEditTaskActionInputV1Schema,
  TriageTransitionTaskActionInputV1Schema, TriageCreateTaskActionInputV1Schema,
  TriageCreateTaskActionResultV1Schema, TRIAGE_TASKS_CHECK_WRITE_ACTION_LOCAL_ID_V1 } from '../../actions/tasksProtocol.js';
import { TriageMountedUiResultV1Schema } from '../../actions/mountedUiProtocol.js';
import { TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1, TriageReobserveEntryResultV1Schema } from '../../actions/reobserveEntryProtocol.js';
import { triageEntryRowKey } from '../../projection/listWindow.js';
import { TriageSetTaskOriginReviewResultV1Schema } from '../../actions/taskReviewProtocol.js';
import { TriageSetTaskOriginErrorResultV1Schema } from '../../actions/taskOriginProtocol.js';
import type { TriageCreateTaskActionInputV1 } from '../../actions/tasksProtocol.js';
import { triageTaskLinkInvocationFailureV1, triageTaskWriteInvocationFailureV1 } from '../../actions/taskWriteFailure.js';
import { isTaskVersionConflict } from '../taskWriteMessage.js';
import { readInternalTaskDetailDataV1 } from '../../internalTasks/detailData.js';
import { internalTaskWriteFailureV1 } from '../../internalTasks/source.js';

type TaskAction = typeof TRIAGE_TASKS_CREATE_ACTION_LOCAL_ID_V1 | typeof TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1
  | typeof TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1;
type AfterTaskWrite = (result: Extract<TriageTaskWriteResultV1, { kind: 'applied' }>) => Promise<void>;
type TaskExecution = Readonly<{ ok: true; result: unknown }> | Readonly<{ ok: false; error: unknown }>;
export function hostTaskExecution(execution: PluginUiActionControlExecution): TaskExecution {
  if (execution.ok) return execution;
  return { ok: false, error: new PluginError({ code: execution.errorCode, message: execution.error,
    retryable: false, details: projectNativeJsonValueForTransport({
      ...(execution.details !== null && typeof execution.details === 'object' ? execution.details : {}),
      ...(execution.requestId === undefined ? {} : { requestId: execution.requestId }) }),
    ...(execution.failureCause === undefined ? {} : { failureCause: execution.failureCause }),
    ...(execution.effectAttempted === undefined ? {} : { effectAttempted: execution.effectAttempted }),
  }) };
}
type TaskAddress = Readonly<{ entryRef: TriageEntryRefV1; sourceInstanceId: string }>;
type TaskWriteAddress = TaskAddress | Readonly<{ draftId: string }>;
type TaskLinkFailure = ReturnType<typeof triageTaskLinkInvocationFailureV1>;
export type TaskEditRead = Readonly<{ fields: TriageTaskFieldsV1; version?: number }>;
type TaskTransitionRead = Readonly<{
  sourceInstanceId: string;
  state: TriageEntryStateV1;
  transitions: NonNullable<TriageTaskCapabilitiesV1['transitions']>;
}>;
type CreatedTaskPerson = Readonly<{
  scope: PluginActionInputById['tasks.internal.share']['scope'];
  person: Readonly<{ id: string; label: string }>;
  sourceInstanceId: string;
}>;
type CreatedTaskPersonWrite = CreatedTaskPerson & Readonly<{
  expectedVersion?: number;
  failure: Exclude<TriageTaskWriteResultV1, { kind: 'applied' }> | null;
}>;
type TaskWriteSnapshot = Readonly<{
  result: TriageTaskWriteResultV1 | null;
  busy: boolean;
  checking: boolean;
  /** A fresh read permits another decision while preserving the previous write's outcome. */
  rebase: TaskEditRead | TaskTransitionRead | null;
  progress: string | null;
  sessionLink: 'linked' | 'failed' | 'unknown' | null;
  sessionLinkFailure: TaskLinkFailure | null;
  linkSessionId: string | null;
  originErrorLink: 'linked' | 'failed' | 'unknown' | null;
  originErrorLinkFailure: TaskLinkFailure | null;
  originError: TriageCreateTaskActionInputV1['originError'] | null;
  reviewLink: 'linked' | 'failed' | 'unknown' | null;
  reviewLinkFailure: TaskLinkFailure | null;
  originReview: TriageCreateTaskActionInputV1['originReview'] | null;
  createdEntryRef: TriageEntryRefV1 | null;
  createdTaskPerson: CreatedTaskPersonWrite | null;
  createdTaskShareFailure: CreatedTaskPersonWrite['failure'];
  createdTaskNotAsked: string | null;
}>;
const IDLE: TaskWriteSnapshot = Object.freeze({ result: null, busy: false, checking: false, rebase: null, progress: null, sessionLink: null, sessionLinkFailure: null, linkSessionId: null, originErrorLink: null, originErrorLinkFailure: null, originError: null, reviewLink: null, reviewLinkFailure: null, originReview: null, createdEntryRef: null, createdTaskPerson: null, createdTaskShareFailure: null, createdTaskNotAsked: null });

/** This is the mounted commit's state, shared by entry rather than by its row or detail renderer. */
function createTaskWriteOperation() {
  let snapshot = IDLE;
  let retired = false;
  let active: AbortController | null = null;
  let intent: Readonly<{ action: TaskAction; input: JsonValue; state?: TriageEntryStateV1 }> | null = null;
  const listeners = new Set<() => void>();
  const publish = (next: TaskWriteSnapshot) => {
    snapshot = Object.freeze(next);
    for (const listener of listeners) listener();
  };
  const refreshReason = () => {
    if (intent?.action !== TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1) return;
    const edit = TriageEditTaskActionInputV1Schema.safeParse(intent.input);
    return edit.success && edit.data.fields.body !== undefined ? 'notesSaved' as const : undefined;
  };
  return {
    snapshot: () => snapshot,
    refreshReason,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    abort() { active?.abort(); },
    dispose() { retired = true; active?.abort(); listeners.clear(); },
    dismissConflict() {
      if (retired || !isTaskVersionConflict(snapshot.result)) return false;
      active?.abort();
      active = null;
      intent = null;
      publish({ ...snapshot, result: null, rebase: null, checking: false });
      return true;
    },
    observeRead() {
      if (!retired && !snapshot.busy && snapshot.result?.kind === 'failed' && snapshot.result.failure?.code === 'server_unreachable') {
        publish({ ...snapshot, result: null });
      }
    },
    adoptCreated(created: TaskWriteSnapshot) {
      if (!retired && !snapshot.busy && snapshot.result === null) publish({ ...created });
    },
    observeSessionLinks(sessionIds: readonly string[]) {
      if (!retired && (snapshot.sessionLink === 'failed' || snapshot.sessionLink === 'unknown')
        && snapshot.linkSessionId !== null && sessionIds.includes(snapshot.linkSessionId)) {
        publish({ ...snapshot, sessionLink: 'linked' });
      }
    },
    prepare(action: TaskAction, input: JsonValue, transition?: Readonly<{ label: string; state?: TriageEntryStateV1 }>) {
      if (retired || snapshot.busy || snapshot.checking) return null;
      if (snapshot.result?.kind === 'uncertain') {
        const { rebase } = snapshot;
        if (rebase === null) return null;
        if ('fields' in rebase) {
          if (action !== TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1) return null;
        } else {
          if (action !== TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1) return null;
          const move = TriageTransitionTaskActionInputV1Schema.safeParse(input);
          if (!move.success || move.data.sourceInstanceId !== rebase.sourceInstanceId) return null;
        }
      }
      intent = { action, input, ...(transition?.state === undefined ? {} : { state: transition.state }) };
      publish({ ...snapshot, result: null, busy: true, checking: false, rebase: null, progress: transition?.label ?? null });
      return { input };
    },
    settle(host: Pick<PluginUiHostApi, 'diagnostic'>, onApplied: TriageDetailRefresh, execution: TaskExecution, beforeRefresh?: AfterTaskWrite) {
      if (retired || !snapshot.busy || intent === null) return;
      const { action, input } = intent;
      let result: TriageTaskWriteResultV1;
      let sessionLink = snapshot.sessionLink;
      let linkSessionId = snapshot.linkSessionId;
      let originErrorLink = snapshot.originErrorLink;
      let originError = snapshot.originError;
      let sessionLinkFailure: TaskLinkFailure | null = null;
      let originErrorLinkFailure: TaskLinkFailure | null = null;
      let reviewLinkFailure: TaskLinkFailure | null = null;
      let reviewLink = snapshot.reviewLink;
      let originReview = snapshot.originReview;
      let createdEntryRef = snapshot.createdEntryRef;
      try {
        if (!execution.ok) throw execution.error;
        const raw = execution.result;
        const created = action === TRIAGE_TASKS_CREATE_ACTION_LOCAL_ID_V1 ? TriageCreateTaskActionResultV1Schema.parse(raw) : null;
        if (created?.kind === 'createdAndLinkAttempted') {
          result = created.creation;
          sessionLink = created.sessionLink ?? null;
          sessionLinkFailure = created.sessionLinkFailure ?? null;
          const creation = TriageCreateTaskActionInputV1Schema.parse(input);
          linkSessionId = typeof creation.linkSession === 'string' ? creation.linkSession : null;
          originErrorLink = created.originErrorLink ?? null;
          originErrorLinkFailure = created.originErrorLinkFailure ?? null;
          originError = creation.originError ?? null;
          reviewLink = created.reviewLink ?? null;
          reviewLinkFailure = created.reviewLinkFailure ?? null;
          originReview = creation.originReview ?? null;
          createdEntryRef = result.kind === 'applied' ? { source: creation.source, ...result.observation.localRef } : null;
        }
        else result = TriageTaskWriteResultV1Schema.parse(raw);
        if (action === TRIAGE_TASKS_CREATE_ACTION_LOCAL_ID_V1 && result.kind === 'applied') {
          createdEntryRef = { source: TriageCreateTaskActionInputV1Schema.parse(input).source, ...result.observation.localRef };
        }
      }
      catch (error) {
        result = triageTaskWriteInvocationFailureV1(error);
      }
      if (retired) return;
      active = null;
      const reason = result.kind === 'applied' ? refreshReason() : undefined;
      if (result.kind !== 'uncertain' && !isTaskVersionConflict(result)) intent = null;
      // A new status stays "Moving to …" until the page has read the Task again, so the old one doesn't come back in between.
      const moving = result.kind === 'applied' && snapshot.progress !== null;
      const hasFollowUp = moving || (result.kind === 'applied' && beforeRefresh !== undefined);
      publish({ result, busy: hasFollowUp, checking: false, rebase: null,
        progress: moving || result.kind === 'uncertain' ? snapshot.progress : null, sessionLink, linkSessionId,
        sessionLinkFailure, originErrorLink, originErrorLinkFailure, originError, reviewLink, reviewLinkFailure, originReview, createdEntryRef, createdTaskPerson: null, createdTaskShareFailure: null, createdTaskNotAsked: null });
      // Hold the write through its follow-up, then release it before the aggregate reread (a new status: after it).
      const release = () => { if (hasFollowUp && !retired) publish({ ...snapshot, busy: false, ...(moving ? { progress: null } : {}) }); };
      const refresh = async () => {
        try {
          if (result.kind === 'applied' && beforeRefresh) await beforeRefresh(result);
        } finally {
          if (!moving) release();
          try { await onApplied(reason); } finally { if (moving) release(); }
        }
      };
      if (result.kind === 'applied' || result.kind === 'uncertain') void refresh().catch(() => {
        host.diagnostic({ code: 'triage_task_reread_unavailable', severity: 'warning',
          message: 'The task write settled, but its authoritative reread was unavailable.' });
      });
      return result;
    },
    async assignCreatedTaskPerson(host: Pick<PluginUiHostApi, 'executeAction'>, initial?: CreatedTaskPerson): Promise<TaskAddress | undefined> {
      const { result, createdEntryRef, createdTaskPerson } = snapshot;
      if (retired || snapshot.busy || result?.kind !== 'applied' || createdEntryRef === null) return;
      const assignment = initial === undefined ? createdTaskPerson
        : { ...initial, expectedVersion: result.observation.snapshot.version, failure: null };
      if (assignment === null) return;
      const { scope, person, sourceInstanceId } = assignment;
      const address = { taskId: createdEntryRef.entryId, ownerAccountId: scope.accountId };
      let { expectedVersion, failure } = assignment;
      let shareFailure = snapshot.createdTaskShareFailure;
      let notAsked = snapshot.createdTaskNotAsked;
      const shouldShare = initial !== undefined || shareFailure !== null;
      const controller = new AbortController();
      const { signal } = controller;
      active = controller;
      publish({ ...snapshot, busy: true, createdTaskPerson: assignment });
      try {
        if (shouldShare) {
          // Share through the same Action as the native sheet, including sealed Task key delivery.
          try {
            const grant = await host.executeAction('tasks.internal.share', { scope, ...address,
              principal: { kind: 'account', accountId: person.id }, accessLevel: 'edit' }, { signal });
            if (grant.status === 'applied') {
              expectedVersion = grant.todo.version ?? expectedVersion;
              shareFailure = null;
            } else shareFailure = internalTaskWriteFailureV1(grant);
          } catch (error) {
            shareFailure = triageTaskWriteInvocationFailureV1(error);
          }
        }
        if (signal.aborted) return;
        // An unknown edit may already have landed. A fresh exact read also supplies the version after a conflict.
        let edited: PluginActionResultById['tasks.internal.edit'] | undefined;
        if (failure?.kind === 'uncertain' || isTaskVersionConflict(failure)) {
          const read = await host.executeAction('tasks.internal.read', address, { signal });
          if (signal.aborted || read.status !== 'applied') return;
          if (read.todo.owner === person.id && read.todo.ask?.to === person.id) edited = read;
          expectedVersion = read.todo.version;
        }
        // An explicit Ask saves both or nothing: whoever can't open the Task doesn't become the one doing it.
        edited ??= await host.executeAction('tasks.internal.edit', {
          ...address, fields: { owner: person.id }, ask: { ask: person.id },
          ...(expectedVersion === undefined ? {} : { expectedVersion }),
        }, { signal });
        if (edited.status === 'refused' && edited.reason === 'task_share_required') {
          notAsked = person.label;
        } else if (edited.status !== 'applied') {
          failure = internalTaskWriteFailureV1(edited);
          return;
        } else {
          shareFailure = null;
          notAsked = null;
        }
        failure = null;
        return { entryRef: createdEntryRef, sourceInstanceId };
      } catch (error) {
        failure = triageTaskWriteInvocationFailureV1(error);
        return;
      } finally {
        if (active === controller) {
          active = null;
          if (!retired) publish({ ...snapshot, busy: false, createdTaskShareFailure: shareFailure, createdTaskNotAsked: notAsked,
            createdTaskPerson: failure === null ? null : { ...assignment, expectedVersion, failure } });
        }
      }
    },
    prepareReviewRepair() {
      const { result, originReview, createdEntryRef } = snapshot;
      if (retired || snapshot.busy || result?.kind !== 'applied' || originReview == null || createdEntryRef === null) return null;
      publish({ ...snapshot, busy: true });
      return { input: { v: 1, entryRef: createdEntryRef,
        displayAtMark: { title: result.observation.snapshot.title, scopeLabel: result.observation.snapshot.scopeLabel }, originReview } };
    },
    settleReviewRepair(execution: TaskExecution) {
      if (retired || !snapshot.busy) return false;
      let reviewLink: TaskWriteSnapshot['reviewLink'];
      let reviewLinkFailure: TaskLinkFailure | null = null;
      try {
        if (!execution.ok) throw execution.error;
        const answer = TriageSetTaskOriginReviewResultV1Schema.parse(execution.result);
        reviewLink = answer.status === 'linked' ? 'linked' : 'failed';
      } catch (error) {
        reviewLinkFailure = triageTaskLinkInvocationFailureV1(error);
        reviewLink = reviewLinkFailure.kind === 'refused' ? 'failed' : 'unknown';
      }
      if (retired) return false;
      active = null;
      publish({ ...snapshot, busy: false, reviewLink, reviewLinkFailure });
      return reviewLink === 'linked';
    },
    prepareOriginRepair() {
      const { result, originError, createdEntryRef } = snapshot;
      if (retired || snapshot.busy || result?.kind !== 'applied' || originError == null || createdEntryRef === null) return null;
      publish({ ...snapshot, busy: true });
      return { input: { v: 1, entryRef: createdEntryRef,
        displayAtMark: { title: result.observation.snapshot.title, scopeLabel: result.observation.snapshot.scopeLabel }, originError } };
    },
    settleOriginRepair(execution: TaskExecution) {
      if (retired || !snapshot.busy) return false;
      let originErrorLink: TaskWriteSnapshot['originErrorLink'];
      let originErrorLinkFailure: TaskLinkFailure | null = null;
      try {
        if (!execution.ok) throw execution.error;
        const answer = TriageSetTaskOriginErrorResultV1Schema.parse(execution.result);
        originErrorLink = answer.status === 'linked' ? 'linked' : 'failed';
      } catch (error) {
        originErrorLinkFailure = triageTaskLinkInvocationFailureV1(error);
        originErrorLink = originErrorLinkFailure.kind === 'refused' ? 'failed' : 'unknown';
      }
      if (retired) return false;
      active = null;
      publish({ ...snapshot, busy: false, originErrorLink, originErrorLinkFailure });
      return originErrorLink === 'linked';
    },
    async checkAgain(host: Pick<PluginUiHostApi, 'executeAction'>, signal?: AbortSignal) {
      const conflict = isTaskVersionConflict(snapshot.result);
      if (retired || snapshot.busy || snapshot.checking || (snapshot.result?.kind !== 'uncertain' && !conflict) || intent === null) return false;
      // A lost create response supplies no safe identity to find or retry. Keep its draft held.
      if (intent.action === TRIAGE_TASKS_CREATE_ACTION_LOCAL_ID_V1) return false;
      const edit = intent.action === TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1
        ? TriageEditTaskActionInputV1Schema.safeParse(intent.input) : null;
      const transition = intent.action === TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1
        ? TriageTransitionTaskActionInputV1Schema.safeParse(intent.input) : null;
      const address = edit?.success ? edit.data : transition?.success ? transition.data : null;
      if (address === null || signal?.aborted) return false;
      const controller = new AbortController();
      active = controller;
      const merged = mergeAbortSignals([signal, controller.signal]);
      const readSignal = merged.signal!;
      publish({ ...snapshot, checking: true });
      try {
        const result = TriageReobserveEntryResultV1Schema.parse(await host.executeAction(TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1, {
          v: 1, entryRef: address.entryRef, sourceInstanceId: address.sourceInstanceId,
          ...(address.lastKnownLocator === undefined ? {} : { lastKnownLocator: address.lastKnownLocator }),
          ...(edit?.success ? { includeTaskFields: true } : {}),
        }, { signal: readSignal }));
        if (retired || readSignal.aborted || result.kind !== 'observed'
          || !pluginJsonValuesEqual(result.entryRef, address.entryRef)
          || result.observation.sourceInstanceId !== address.sourceInstanceId
          || result.observation.outcome.kind !== 'present') return false;
        const outcome = result.observation.outcome;
        const accept = transition?.success && transition.data.claim?.kind === 'accept' ? transition.data.claim : undefined;
        const acceptance = accept === undefined ? undefined : readInternalTaskDetailDataV1(result.detailData)?.acceptance;
        const expectedVersion = transition?.success ? transition.data.expectedVersion : undefined;
        // A child's change can move a job's displayed status without touching its edition.
        const editionAdvanced = expectedVersion === undefined
          || (outcome.snapshot.version !== undefined && outcome.snapshot.version > expectedVersion);
        const stateMatches = accept === undefined && transition?.success && editionAdvanced && intent.state !== undefined
          && Object.entries(intent.state).every(([field, value]) =>
            pluginJsonValuesEqual(outcome.snapshot.state[field as keyof TriageEntryStateV1], value));
        if (stateMatches && (transition.data.fieldValues?.length ?? 0) > 0) {
          // The source confirmed the status. The submitted native field values remain unknown.
          publish({ ...snapshot, rebase: { sourceInstanceId: address.sourceInstanceId, state: outcome.snapshot.state,
            transitions: outcome.snapshot.taskCapabilities?.transitions ?? [] }, checking: false });
          return false;
        }
        const matches = edit?.success
          ? result.taskFields !== undefined && Object.keys(edit.data.fields).length > 0 && Object.entries(edit.data.fields).every(([field, value]) =>
            pluginJsonValuesEqual(result.taskFields?.[field as keyof TriageTaskFieldsV1], value))
          : accept === undefined ? stateMatches : acceptance?.returnVersion === accept.returnVersion && acceptance.by !== undefined;
        if (conflict || !matches) {
          if (edit?.success && result.taskFields !== undefined) {
            publish({ ...snapshot, rebase: { fields: result.taskFields, version: outcome.snapshot.version }, checking: false });
          } else if (accept !== undefined) {
            publish({ ...snapshot, rebase: { sourceInstanceId: address.sourceInstanceId, state: outcome.snapshot.state,
              transitions: outcome.snapshot.taskCapabilities?.transitions ?? [] }, checking: false });
          }
          return false;
        }
        const { entryRef } = address;
        publish({ ...snapshot, result: { kind: 'applied', observation: { ...outcome,
          localRef: { kindId: entryRef.kindId, collisionScope: entryRef.collisionScope, entryId: entryRef.entryId } } },
          busy: false, checking: false, rebase: null, progress: null });
        intent = null;
        return true;
      } catch { return false; }
      finally {
        merged.dispose();
        if (active === controller) {
          active = null;
          if (!retired && snapshot.checking) publish({ ...snapshot, checking: false });
        }
      }
    },
  };
}
type TaskWriteOperation = ReturnType<typeof createTaskWriteOperation>;
const sharedKey = (ref: TriageEntryRefV1) => `tasks/mounted-write/v1:${triageEntryRowKey(ref)}`;
const draftKey = (draftId: string) => `tasks/mounted-create-write/v1:${draftId}`;
function acquire(scope: PluginEphemeralSharedScope | null, key: string, retainWhenIdle = true) {
  return scope?.acquire(key, () => {
    const value = createTaskWriteOperation();
    // Uncertainty survives a detail close or virtualized row; Account/generation retirement clears it.
    return { value, ...(retainWhenIdle ? { retainWhenIdle: true as const } : {}), dispose: () => value.dispose() };
  }) ?? null;
}

function useTaskWriteOperation(key: string | null) {
  const scope = usePluginUiEphemeralSharedScope();
  const local = React.useMemo(createTaskWriteOperation, [scope, key]);
  const committed = React.useRef<Readonly<{ scope: typeof scope; key: string | null; operation: TaskWriteOperation }> | null>(null);
  const subscribe = React.useCallback((listener: () => void) => {
    const lease = key === null ? null : acquire(scope, key);
    const operation = key === null ? local : lease?.value;
    if (operation === undefined) return () => {};
    const binding = { scope, key, operation };
    committed.current = binding;
    const unsubscribe = operation.subscribe(listener);
    return () => {
      unsubscribe();
      if (committed.current === binding) committed.current = null;
      lease?.release();
    };
  }, [scope, key, local]);
  const read = React.useCallback(() => committed.current?.scope === scope && committed.current.key === key
    ? committed.current.operation.snapshot() : IDLE, [scope, key]);
  const snapshot = React.useSyncExternalStore(subscribe, read, read);
  React.useEffect(() => () => { if (key === null) local.abort(); }, [local, key]);
  const operation = () => committed.current?.scope === scope && committed.current.key === key ? committed.current.operation : null;
  return { snapshot, operation };
}

export function useTriageTaskCommit(onApplied: TriageDetailRefresh, address?: TaskWriteAddress, linkedSessionIds?: readonly string[]) {
  const host = usePluginHostApi();
  const scope = usePluginUiEphemeralSharedScope();
  const key = address === undefined ? null : 'entryRef' in address ? sharedKey(address.entryRef)
    : draftKey(address.draftId);
  const { snapshot, operation } = useTaskWriteOperation(key);
  React.useEffect(() => {
    if (linkedSessionIds !== undefined) operation()?.observeSessionLinks(linkedSessionIds);
  }, [scope, key, snapshot.sessionLink, snapshot.linkSessionId, linkedSessionIds]);
  const adoptCreated = (owner: TaskWriteOperation) => {
    const created = owner.snapshot();
    if (created.result?.kind !== 'applied' || created.createdEntryRef === null) return;
    const lease = acquire(scope, sharedKey(created.createdEntryRef));
    lease?.value.adoptCreated(created);
    lease?.release();
  };
  const reobserve: TriageDetailRefresh = async (reason) => {
    // Retire saved Notes before the editor closes. Other writes can refresh in the background.
    if (reason === undefined) await Promise.resolve();
    await onApplied(reason);
  };
  // Action controls retain the controller that prepared the gesture, including its operation when selection moves.
  let preparedOwner: TaskWriteOperation | null = null;
  const { rebase, ...write } = snapshot;
  return { ...write,
    rebase: rebase !== null && 'fields' in rebase ? rebase : null,
    transitionRead: rebase !== null && 'state' in rebase && address !== undefined && 'entryRef' in address
      && rebase.sourceInstanceId === address.sourceInstanceId ? rebase : null,
    prepare: (action: TaskAction, input: JsonValue, transition?: Readonly<{ label: string; state?: TriageEntryStateV1 }>) => {
      preparedOwner = operation();
      return preparedOwner?.prepare(action, input, transition) ?? null;
    },
    settle: (execution: PluginUiActionControlExecution, beforeRefresh?: AfterTaskWrite, deferCreated = false) => {
      const owner = preparedOwner;
      if (owner === null) return;
      const result = owner.settle(host, reobserve, hostTaskExecution(execution), beforeRefresh);
      if (!deferCreated) adoptCreated(owner);
      return result;
    },
    assignCreatedTaskPerson: async (initial?: CreatedTaskPerson) => {
      const owner = initial === undefined ? operation() : preparedOwner;
      if (owner === null) return;
      const result = await owner.assignCreatedTaskPerson(host, initial);
      if (result !== undefined) {
        adoptCreated(owner);
        void reobserve().catch(() => {
          host.diagnostic({ code: 'triage_task_reread_unavailable', severity: 'warning',
            message: 'The task write settled, but its authoritative reread was unavailable.' });
        });
      }
      return result;
    },
    prepareReviewRepair: () => {
      preparedOwner = operation();
      return preparedOwner?.prepareReviewRepair() ?? null;
    },
    settleReviewRepair: (execution: PluginUiActionControlExecution) => preparedOwner?.settleReviewRepair(hostTaskExecution(execution)) ?? false,
    prepareOriginRepair: () => {
      preparedOwner = operation();
      return preparedOwner?.prepareOriginRepair() ?? null;
    },
    settleOriginRepair: (execution: PluginUiActionControlExecution) => preparedOwner?.settleOriginRepair(hostTaskExecution(execution)) ?? false,
    dismissConflict: () => {
      if (operation()?.dismissConflict()) void reobserve().catch(() => {
        host.diagnostic({ code: 'triage_task_reread_unavailable', severity: 'warning',
          message: 'The current task could not be read after dismissing its edit conflict.' });
      });
    },
    checkAgain: async () => {
      const reason = operation()?.refreshReason();
      let resolved = false;
      try {
        if (address !== undefined && 'entryRef' in address) resolved = TriageMountedUiResultV1Schema.parse(await host.executeAction(TRIAGE_TASKS_CHECK_WRITE_ACTION_LOCAL_ID_V1,
          { v: 1, entryRef: address.entryRef })).status === 'applied';
      } catch { /* Read failure cannot resolve the preceding write. */ }
      if (resolved) void reobserve(reason).catch(() => {});
      const latest = operation()?.snapshot().rebase;
      return { applied: resolved, rebase: latest != null && 'fields' in latest ? latest : null };
    },
  };
}

/** A mounted reader subscribes only to its task or draft, with zero reads or work for unrelated writes. */
export function useTriageTaskWriteState(address: TriageEntryRefV1 | Readonly<{ draftId: string }> | null) {
  return useTaskWriteOperation(address === null ? null : 'draftId' in address ? draftKey(address.draftId) : sharedKey(address)).snapshot;
}

/** A successful exact Task read retires the Home reachability failure; uncertainty keeps its own recovery. */
export function observeTriageTaskRead(scope: PluginEphemeralSharedScope | null, entryRef: TriageEntryRefV1): void {
  const lease = acquire(scope, sharedKey(entryRef), false);
  try { lease?.value.observeRead(); }
  finally { lease?.release(); }
}

/** Agent/MCP/CLI recovery through the incumbent mounted UI Action, using the same authoritative reader. */
export async function checkTriageTaskWrite(scope: PluginEphemeralSharedScope | null, entryRef: TriageEntryRefV1,
  host: Pick<PluginUiHostApi, 'executeAction'>, signal: AbortSignal) {
  const lease = acquire(scope, sharedKey(entryRef));
  if (lease === null) return false;
  try { return await lease.value.checkAgain(host, signal); }
  finally { lease.release(); }
}
