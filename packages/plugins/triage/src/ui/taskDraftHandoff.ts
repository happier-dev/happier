import type { PluginEphemeralSharedScope } from '@happier-dev/plugin-sdk';
import { TriageTaskDraftLaunchV1Schema, type TriageTaskDraftV1 } from '../actions/tasksProtocol.js';
import { mintTriageOpaqueIdV1 } from '../opaqueId.js';
import { triageEntryRowKey } from '../projection/listWindow.js';
import type { TriageCreatedTask, TriageCreatedTaskStart } from './detail/taskCreatedParticipant.js';

function acquireCreatedTaskStarts(scope: PluginEphemeralSharedScope | null) {
  return scope?.acquireAccountBound?.('tasks/created-start-handoff/v1', () => {
    const starts = new Map<string, TriageCreatedTaskStart>();
    return { value: starts, retainWhenIdle: true, dispose: () => starts.clear() };
  }) ?? null;
}

function createdTaskStartKey(entryRef: TriageCreatedTask['entryRef'], sourceInstanceId: TriageCreatedTask['sourceInstanceId']) {
  return JSON.stringify([triageEntryRowKey(entryRef), sourceInstanceId]);
}

/** A saved Task's destination can consume this start even when it opens in another mount. */
export function stageTriageCreatedTaskStart(scope: PluginEphemeralSharedScope | null, created: TriageCreatedTask) {
  const { start } = created;
  if (start === undefined) return undefined;
  const lease = acquireCreatedTaskStarts(scope);
  if (lease === null) return undefined;
  const key = createdTaskStartKey(created.entryRef, created.sourceInstanceId);
  lease.value.set(key, start);
  lease.release();
  return () => {
    if (lease.value.get(key) === start) lease.value.delete(key);
  };
}

export function takeTriageCreatedTaskStart(
  scope: PluginEphemeralSharedScope | null,
  entryRef: TriageCreatedTask['entryRef'],
  sourceInstanceId: TriageCreatedTask['sourceInstanceId'],
): TriageCreatedTaskStart | undefined {
  const lease = acquireCreatedTaskStarts(scope);
  if (lease === null) return undefined;
  const key = createdTaskStartKey(entryRef, sourceInstanceId);
  const start = lease.value.get(key);
  lease.value.delete(key);
  lease.release();
  return start;
}

/** Draft text stays on this client; navigation carries only its address. */
function acquireDrafts(scope: PluginEphemeralSharedScope | null) {
  // The Action and destination can come from independent artifacts on one Account.
  return scope?.acquireAccountBound?.('tasks/create-draft-handoff/v1', () => {
    const drafts = new Map<string, TriageTaskDraftV1>();
    return { value: drafts, retainWhenIdle: true, dispose: () => drafts.clear() };
  }) ?? null;
}

export function stageTriageTaskDraft(scope: PluginEphemeralSharedScope | null, fields: TriageTaskDraftV1) {
  const lease = acquireDrafts(scope);
  if (lease === null) return null;
  const draftId = mintTriageOpaqueIdV1();
  lease.value.set(draftId, fields);
  lease.release();
  return {
    input: { v: 1 as const, kind: 'createTask' as const, draftId },
    discard: () => { lease.value.delete(draftId); },
  };
}

export type TriageTaskDraftLaunch =
  | Readonly<{ status: 'none' }>
  | Readonly<{ status: 'unavailable' }>
  | Readonly<{ status: 'ready'; fields: TriageTaskDraftV1; discard(): void }>;

/** Read without consuming during render; the committed create surface takes custody. */
export function readTriageTaskDraftLaunch(scope: PluginEphemeralSharedScope | null, input: unknown): TriageTaskDraftLaunch {
  const parsed = TriageTaskDraftLaunchV1Schema.safeParse(input);
  if (!parsed.success) return { status: 'none' };
  const lease = acquireDrafts(scope);
  if (lease === null) return { status: 'unavailable' };
  const fields = lease.value.get(parsed.data.draftId);
  lease.release();
  return fields === undefined ? { status: 'unavailable' } : {
    status: 'ready', fields, discard: () => { lease.value.delete(parsed.data.draftId); },
  };
}
