import * as React from 'react';
import { usePluginUiEphemeralSharedScope } from '@happier-dev/plugin-ui';
import type { RenderContext, SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import type { TriageEntryRefV1, TriageTaskCreationPlaceV1 } from '@happier-dev/triage-protocol/v1';
import type { PluginEphemeralSharedScope } from '@happier-dev/plugin-sdk';
import { TriageTaskDraftLaunchV1Schema, type TriageTaskDraftV1 } from '../actions/tasksProtocol.js';
import { mintTriageOpaqueIdV1 } from '../opaqueId.js';
import { triageEntryRowKey } from '../projection/listWindow.js';
import type { TaskParticipantChoice, TriageCreatedTask, TriageCreatedTaskStart } from './detail/taskCreatedParticipant.js';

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

type TriageTaskDraftWhere = Readonly<{
  sourceInstanceId: string;
  kindId: string;
  place?: TriageTaskCreationPlaceV1;
  child?: TriageTaskCreationPlaceV1;
}>;

type TriageTaskDraftFormState = Readonly<{
  fields: TriageTaskDraftV1 & Readonly<Record<string, unknown>>;
  where: TriageTaskDraftWhere | null | undefined;
  leftOut: ReadonlySet<string>;
  linkSession: boolean;
  participant: TaskParticipantChoice | null;
}>;

/** The same form state is used by every presentation of a staged draft. */
export function createTriageTaskDraftForm(fields: TriageTaskDraftV1 = {}) {
  let state: TriageTaskDraftFormState = {
    fields, where: undefined, leftOut: new Set(), linkSession: fields.linkSession !== undefined, participant: null,
  };
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    update(patch: Partial<TriageTaskDraftFormState>) {
      state = { ...state, ...patch };
      for (const listener of listeners) listener();
    },
  };
}

/** Draft state stays on this client; navigation carries only its address. */
function acquireDrafts(scope: PluginEphemeralSharedScope | null) {
  // The Action and destination can come from independent artifacts on one Account.
  return scope?.acquireAccountBound?.('tasks/create-draft-handoff/v1', () => {
    const drafts = new Map<string, ReturnType<typeof createTriageTaskDraftForm>>();
    return { value: drafts, retainWhenIdle: true, dispose: () => drafts.clear() };
  }) ?? null;
}

export function stageTriageTaskDraft(scope: PluginEphemeralSharedScope | null, fields: TriageTaskDraftV1) {
  const lease = acquireDrafts(scope);
  if (lease === null) return null;
  const draftId = mintTriageOpaqueIdV1();
  lease.value.set(draftId, createTriageTaskDraftForm(fields));
  lease.release();
  return {
    input: { v: 1 as const, kind: 'createTask' as const, draftId },
    discard: () => { lease.value.delete(draftId); },
  };
}

export function readTriageTaskDraftForm(scope: PluginEphemeralSharedScope | null, draftId: string | undefined) {
  if (draftId === undefined) return undefined;
  const lease = acquireDrafts(scope);
  if (lease === null) return undefined;
  const form = lease.value.get(draftId);
  lease.release();
  return form;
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
  const form = lease.value.get(parsed.data.draftId);
  lease.release();
  return form === undefined ? { status: 'unavailable' } : {
    status: 'ready',
    get fields() { return form.getSnapshot().fields; },
    discard: () => { lease.value.delete(parsed.data.draftId); },
  };
}

type OwnTaskDeleteRequest = Readonly<{
  account: NonNullable<SurfaceContext['accountScope']>;
  task: TriageEntryRefV1;
  parent: TriageEntryRefV1 | null;
  title: string;
}>;

function acquireOwnTaskDelete(scope: PluginEphemeralSharedScope | null) {
  return scope?.acquireAccountBound?.('tasks/own-delete-handoff/v1', () => {
    const slot: { request?: OwnTaskDeleteRequest } = {};
    return { value: slot, retainWhenIdle: true, dispose: () => { delete slot.request; } };
  }) ?? null;
}

export function stageTriageOwnTaskDelete(scope: PluginEphemeralSharedScope | null, request: OwnTaskDeleteRequest) {
  const lease = acquireOwnTaskDelete(scope);
  if (lease === null) return null;
  lease.value.request = request;
  lease.release();
  return () => { if (lease.value.request === request) delete lease.value.request; };
}

export type TriageOwnTaskDeleteArrival = Readonly<{
  task: TriageEntryRefV1;
  parent: TriageEntryRefV1 | null;
  title: string;
  take(): boolean;
  finish(): void;
}>;

export function useTriageOwnTaskDeleteArrival(
  context: RenderContext, target: TriageEntryRefV1 | null | undefined,
): TriageOwnTaskDeleteArrival | undefined {
  const scope = usePluginUiEphemeralSharedScope();
  const { surface, subPath, launch } = context;
  const serverId = surface.accountScope?.serverId;
  const accountId = surface.accountScope?.accountId;
  const targetKey = target == null ? target : triageEntryRowKey(target);
  const page = JSON.stringify([surface.mount, serverId, accountId,
    targetKey === undefined ? ['other', subPath] : targetKey]);
  const presented = context.activity?.active !== false
    && surface.mount.kind === 'destination' && surface.mount.container === 'appPage';
  const last = React.useRef<{ scope: typeof scope; page: string; launch: typeof launch }>(undefined);
  const [arrival, setArrival] = React.useState<{ page: string; scope: typeof scope; value: TriageOwnTaskDeleteArrival }>();

  React.useLayoutEffect(() => {
    if (!presented || scope === null) {
      last.current = undefined;
      setArrival(undefined);
      return;
    }
    const previous = last.current;
    last.current = { page, scope, launch };
    if (previous?.scope === scope && previous.page === page && (launch === undefined || previous.launch === launch)) return;
    setArrival(undefined);
    const lease = acquireOwnTaskDelete(scope);
    if (lease === null) return;
    const { request } = lease.value;
    delete lease.value.request;
    lease.release();
    // Accepted gap: an open that reports success without mounting can start the hold on the next visit to that exact target in this App run.
    if (request === undefined || request.account.serverId !== serverId || request.account.accountId !== accountId
        || targetKey !== (request.parent === null ? null : triageEntryRowKey(request.parent))) return;
    let available = true;
    const value: TriageOwnTaskDeleteArrival = {
      task: request.task, parent: request.parent, title: request.title,
      take: () => {
        if (!available) return false;
        available = false;
        return true;
      },
      finish: () => setArrival(current => current?.value === value ? undefined : current),
    };
    setArrival({ page, scope, value });
  }, [accountId, launch, page, presented, scope, serverId, targetKey]);

  return presented && arrival?.page === page && arrival.scope === scope ? arrival.value : undefined;
}
