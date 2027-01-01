import * as React from 'react';
import { usePluginUiEphemeralSharedScope } from '@happier-dev/plugin-ui';
import type { RenderContext, SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import type { TriageEntryRefV1, TriageTaskCreationPlaceV1, TriageTaskFieldV1 } from '@happier-dev/triage-protocol/v1';
import type { PluginEphemeralSharedScope } from '@happier-dev/plugin-sdk';
import { TriageTaskDraftLaunchV1Schema, type TriageTaskDraftV1 } from '../actions/tasksProtocol.js';
import { mintTriageOpaqueIdV1 } from '../opaqueId.js';
import { triageEntryRowKey } from '../projection/listWindow.js';
import type { TaskEditRead } from './detail/taskWrite.js';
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

function createDraftState<State>(initial: State) {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    update(updater: (previous: State) => State) {
      state = updater(state);
      for (const listener of listeners) listener();
    },
  };
}

/** The same form state is used by every presentation of a staged draft. */
export function createTriageTaskDraftForm(fields: TriageTaskDraftV1 = {}) {
  const state = createDraftState<TriageTaskDraftFormState>({
    fields, where: undefined, leftOut: new Set(), linkSession: fields.linkSession !== undefined, participant: null,
  });
  return {
    ...state,
    kind: 'create' as const,
    update(patch: Partial<TriageTaskDraftFormState>) {
      state.update(previous => ({ ...previous, ...patch }));
    },
  };
}

/** The task's text edits in one deliberate Save; every other field is its own typed property. */
export const TASK_TEXT_FIELDS = ['title', 'body'] as const satisfies readonly TriageTaskFieldV1[];
/** How a Task is tested is written on its own, under its notes. */
export const TASK_TEST_FIELDS = ['howTested'] as const satisfies readonly TriageTaskFieldV1[];
export const TASK_WRITTEN_FIELDS = [...TASK_TEXT_FIELDS, ...TASK_TEST_FIELDS] as const;
export type TaskWrittenField = (typeof TASK_WRITTEN_FIELDS)[number];

function createTaskTextDraft(writes: readonly TaskWrittenField[], base: TaskEditRead) {
  return { kind: 'edit' as const, writes, ...createDraftState({ base, draft: base.fields }) };
}

export type TaskTextDraft = ReturnType<typeof createTaskTextDraft>;

type TaskChangeDraft = Readonly<{
  kind: 'changeRequest';
  about: Readonly<{ kind: 'returned' | 'finished'; edition: string }>;
  words: string;
}>;

export function taskChangeDraftKey(
  mount: SurfaceContext['mount'], entryRef: TriageEntryRefV1, sourceInstanceId: string,
): string {
  return JSON.stringify(['changeRequest', mount.kind === 'destination'
    ? [mount.destination.pluginId, mount.destination.localId, mount.container, mount.instanceKey]
    : mount.kind, triageEntryRowKey(entryRef), sourceInstanceId]);
}


/** Draft state stays on this client; navigation carries only its address. */
function acquireDrafts(scope: PluginEphemeralSharedScope | null) {
  // The Action and destination can come from independent artifacts on one Account.
  return scope?.acquireAccountBound?.('tasks/create-draft-handoff/v1', () => {
    const drafts = new Map<string, ReturnType<typeof createTriageTaskDraftForm> | TaskTextDraft | TaskChangeDraft>();
    return { value: drafts, retainWhenIdle: true, dispose: () => drafts.clear() };
  }) ?? null;
}

export function useTriageTaskChangeDraft(key: string | undefined) {
  const scope = usePluginUiEphemeralSharedScope();
  const handoff = React.useMemo(() => {
    if (key === undefined) return null;
    const lease = acquireDrafts(scope);
    const draft = lease?.value.get(key);
    lease?.release();
    return draft?.kind === 'changeRequest' ? draft : null;
  }, [scope, key]);
  const [local, setLocal] = React.useState<{ key: string | undefined; draft: TaskChangeDraft | null }>();
  return {
    draft: local?.key === key && local !== undefined ? local.draft : handoff,
    update(next: Omit<TaskChangeDraft, 'kind'> | null) {
      const draft = next === null ? null : { kind: 'changeRequest' as const, ...next };
      if (key !== undefined) {
        const lease = acquireDrafts(scope);
        if (draft !== null) lease?.value.set(key, draft);
        else lease?.value.delete(key);
        lease?.release();
      }
      setLocal({ key, draft });
    },
  };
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
  return form?.kind === 'create' ? form : undefined;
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
  return form?.kind !== 'create' ? { status: 'unavailable' } : {
    status: 'ready',
    get fields() { return form.getSnapshot().fields; },
    discard: () => { lease.value.delete(parsed.data.draftId); },
  };
}

/** The App can replace the whole Details surface while leaving the addressed tab open. */
export function useTriageTaskTextDraft(
  mount: SurfaceContext['mount'], entryRef: TriageEntryRefV1, sourceInstanceId: string | undefined,
) {
  const scope = usePluginUiEphemeralSharedScope();
  const key = mount.kind === 'destination' && mount.container === 'detailsTab'
    && mount.instanceKey !== undefined && sourceInstanceId !== undefined
    ? JSON.stringify(['edit', mount.destination.pluginId, mount.destination.localId, mount.instanceKey,
      triageEntryRowKey(entryRef), sourceInstanceId])
    : undefined;
  const [form, setForm] = React.useState<TaskTextDraft | null>(() => {
    if (key === undefined) return null;
    const lease = acquireDrafts(scope);
    const draft = lease?.value.get(key);
    lease?.release();
    return draft?.kind === 'edit' ? draft : null;
  });
  return {
    form,
    open(writes: readonly TaskWrittenField[], base: TaskEditRead) {
      const draft = createTaskTextDraft(writes, base);
      if (key !== undefined) {
        const lease = acquireDrafts(scope);
        lease?.value.set(key, draft);
        lease?.release();
      }
      setForm(draft);
    },
    close(draft: TaskTextDraft) {
      if (key !== undefined) {
        const lease = acquireDrafts(scope);
        if (lease?.value.get(key) === draft) lease.value.delete(key);
        lease?.release();
      }
      setForm(current => current === draft ? null : current);
    },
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
