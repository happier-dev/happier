import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { TaskPlanBatchRequestV1Schema, TaskResourceContentV1Schema, TaskResourceDeleteRequestV1Schema, type TaskAccessGrantRowV1 } from '@happier-dev/protocol/todos/taskResourceV1';
import type { TaskResourceClientOptionsV1 } from '@happier-dev/protocol/todos/taskResourceClientV1';
import { bindTodoClaimV1, createTodoItemV1, transitionTodoItemV1, type TodoClaimAttemptBindingV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { parseTriageRouteSubPathV1 } from '../ui/navigation/location.js';
import { TRIAGE_TASKS_DELETE_ACTION_LOCAL_ID_V1 } from '../actions/tasksProtocol.js';
import { PluginError, type PluginServices } from '@happier-dev/plugin-sdk';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import type { TodoLinkedEvidenceReaderV1 } from '@happier-dev/protocol/todos/todoLinkedTaskV1';
import { TodoItemV1StoredSchema } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { PLUGIN_MANIFEST, TRIAGE_PLUGIN } from '../manifest.js';

import { InternalTaskActionIdSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { TriageGetResultV1Schema, TriageScanResultV1Schema } from '@happier-dev/triage-protocol/v1';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from './identity.js';
import { INTERNAL_TASK_SOURCE_RECORD_V1 } from './configuration.js';

type SpendingPort = Parameters<typeof executeInternalTaskAction>[0]['spending'];

export const scope = { serverId: 'home', accountId: 'account' };
const instance = INTERNAL_TASK_SOURCE_RECORD_V1.value.configured;
// Same released shape as ../0.2/apps/ui/sources/sync/domains/todos/todoOps.ts
// at a7cfad84168f21b364b37d431175f50c311acb7e; labels are a later optional refinement.
export const predecessor = { id: 'old', title: 'Existing task', done: false, createdAt: 17, updatedAt: 18,
  linkedSessions: { session: { title: 'Existing work', linkedAt: 19 } } };

export async function fixture(resources?: TaskResourceClientOptionsV1, rows = new Map<string, { value: unknown; version: number }>([
    ['todo.old', { value: { ...predecessor, labels: ['bug'] }, version: 1 }],
    ['todo.other', { value: { ...predecessor, id: 'other', labels: ['bug', 'docs'] }, version: 1 }],
  ]), viewer = scope, linkedEvidence?: TodoLinkedEvidenceReaderV1, spending?: SpendingPort) {
  const reads: string[] = [];
  const port: AccountJsonKvCollectionPort = {
    read: async key => { reads.push(key); return structuredClone(rows.get(key) ?? { value: null, version: -1 }); },
    list: async prefix => [...rows].filter(([key]) => key.startsWith(prefix)).map(([key, row]) => ({ key, ...structuredClone(row) })),
    mutate: async mutations => {
      const errors = mutations.filter(row => row.version !== (rows.get(row.key)?.version ?? -1))
        .map(row => ({ key: row.key, ...structuredClone(rows.get(row.key) ?? { value: null, version: -1 }) }));
      if (errors.length) return { success: false, errors };
      const results = mutations.map(row => { const version = row.version + 1;
        rows.set(row.key, { value: structuredClone(row.value), version }); return { key: row.key, version }; });
      return { success: true, results };
    },
  };
  const execute = (id: string, input: unknown, claimant?: TodoClaimAttemptBindingV1) => executeInternalTaskAction({
    actionId: InternalTaskActionIdSchema.parse(id), input, claimant, scope: viewer, port, linkedEvidence, spending, requireCurrent: () => {}, createId: () => 'new', ...(resources === undefined ? {} : { resources }) });
  const executor = createActionExecutor({
    internalTaskAction: async ({ actionId, input }) => execute(actionId, input),
  } as ActionExecutorDeps);
  const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: scope.serverId } as const;
  // The host transport calls the real executor. KV and Task resource reads use the same persistent boundary.
  const invoke = async (id: string, input: unknown) => {
    const result = await executor.execute(InternalTaskActionIdSchema.parse(id), input, context);
    if (result.ok) return result.result;
    // As the host hands a refusal to a plugin: its code stays its code.
    throw new PluginError({ code: result.errorCode, message: result.error, retryable: false });
  };
  const actions = { execute: resources === undefined ? execute : invoke } as unknown as PluginServices['actions'];
  const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: TRIAGE_PLUGIN, services: { actions } });
  const scan = () => kit.invokeAction('internal/tasks/scan-v1', { v: 1, instance, page: { kind: 'initial', limit: 20 } })
    .then(value => TriageScanResultV1Schema.parse(value));
  const detail = (taskId = 'old') => kit.invokeAction('internal/tasks/get-v1', { v: 1, instance,
    localRef: { kindId: 'task', collisionScope: 'personal', entryId: taskId } }).then(value => TriageGetResultV1Schema.parse(value));
  return { rows, reads, execute, kit, scan, detail, executor, context, invoke };
}

export async function graphFixture(options: { childOnly?: boolean; conflictOnDelete?: boolean; encrypted?: boolean;
  /** What a shared reader may do with the Task. */
  rows?: Map<string, { value: unknown; version: number }>;
  sharedTaskIds?: readonly string[];
  access?: 'edit' | 'view'; spending?: SpendingPort; linkedEvidence?: TodoLinkedEvidenceReaderV1; taskGrants?: (id: string) => readonly TaskAccessGrantRowV1[] } = {}) {
  const viewer = options.childOnly ? { ...scope, accountId: 'guest' } : scope;
  const ref = (id: string) => ({ source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(id, options.childOnly ? scope.accountId : undefined) });
  const task = (id: string, title: string, parentId?: string) => createTodoItemV1({ id, title,
    ...(parentId === undefined ? {} : { parentId }) }, 1);
  const rows = options.rows ?? new Map<string, { value: unknown; version: number }>([
    ['todo.old', { value: task('old', 'Existing task', 'other'), version: 1 }],
    ['todo.other', { value: options.spending === undefined ? task('other', 'Existing job')
      : createTodoItemV1({ id: 'other', title: 'Existing job', group: true }, 1), version: 1 }],
    ['todo.destination', { value: task('destination', 'Destination job'), version: 1 }],
  ]);
  // Home only ever holds what the Account sealed; the box itself is the platform's.
  const seal = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64');
  const unseal = (box: string): unknown => JSON.parse(Buffer.from(box, 'base64').toString());
  const resource = (taskId: string, row: { value: unknown; version: number }) => ({
    taskId, ownerAccountId: scope.accountId, version: row.version, access: options.childOnly ? options.access ?? 'edit' : 'owner',
    encryptionMode: options.encrypted ? 'e2ee' : 'plain', encryptedDataKey: null,
    content: options.encrypted ? { t: 'encrypted', c: seal(row.value) } : { t: 'plain', v: row.value },
  });
  const sharedTaskIds = new Set(options.sharedTaskIds ?? ['old']);
  const requests: string[] = [];
  const network: { down: boolean; readStatus?: number } = { down: false };
  const rejectCrypto = (): never => { throw new Error('Unexpected encrypted Task'); };
  const f = await fixture({
    accountId: viewer.accountId, requireCurrent() {},
    crypto: { randomBytes: rejectCrypto, sealAccount: options.encrypted ? async value => seal(value) : rejectCrypto, openKey: rejectCrypto, open: rejectCrypto,
      seal: rejectCrypto, openAccount: options.encrypted ? async box => ({ value: unseal(box) }) : rejectCrypto },
    async request({ method, path, body }) {
      requests.push(`${method} ${path}`);
      if (network.down) throw new TypeError('Network request failed');
      if (method === 'POST' && path === '/v1/tasks/batch') {
        const batch = TaskPlanBatchRequestV1Schema.parse(body);
        const value = (content: ReturnType<typeof TaskResourceContentV1Schema.parse>) => content.t === 'plain' ? content.v : unseal(content.c);
        const index = TaskResourceContentV1Schema.parse(JSON.parse(Buffer.from(batch.index.value, 'base64').toString()));
        const mutations = [
          ...batch.writes.map(row => ({ key: `todo.${row.taskId}`, version: row.expectedVersion, value: value(row.content) })),
          ...batch.removals.map(row => ({ key: `todo.${row.taskId}`, version: row.expectedVersion, value: null })),
          { key: 'todo.index', version: batch.index.expectedVersion, value: value(index) },
        ];
        const checked = [...mutations, ...(batch.checks ?? []).map(row => ({ key: `todo.${row.taskId}`, version: row.expectedVersion }))];
        const conflict = checked.find(row => (rows.get(row.key)?.version ?? -1) !== row.version);
        if (conflict) return { status: 409, body: { error: 'task_version_conflict', key: conflict.key } };
        const results = mutations.map(({ key, version, value }) => {
          rows.set(key, { value, version: version + 1 });
          return { key, version: version + 1 };
        });
        return { status: 200, body: { success: true, results } };
      }
      if (path.startsWith('/v1/tasks?') || path === '/v1/tasks') {
        return { status: 200, body: { tasks: [...rows].filter(([key]) => key !== 'todo.index' && (!options.childOnly || sharedTaskIds.has(key.slice(5))))
          .map(([key, row]) => resource(key.slice(5), row)), selectionApplied: true } };
      }
      const [, , , , id] = path.split('/');
      const key = `todo.${id}`;
      const current = rows.get(key);
      if (current === undefined || (options.childOnly && !sharedTaskIds.has(id))) return { status: 404, body: { error: 'task_not_found' } };
      if (method === 'GET' && network.readStatus !== undefined) {
        return { status: network.readStatus, body: { error: 'task_storage_unavailable' } };
      }
      if (path.endsWith('/grants')) return { status: 200, body: {
        ownerAccountId: scope.accountId, taskId: id, access: 'owner', grants: options.taskGrants?.(id) ?? [],
      } };
      if (method === 'DELETE') {
        const { expectedVersion, changes } = TaskResourceDeleteRequestV1Schema.parse(body);
        if (expectedVersion !== current.version || changes.some(change => rows.get(`todo.${change.taskId}`)?.version !== change.expectedVersion)) {
          return { status: 409, body: { error: 'task_version_conflict' } };
        }
        for (const { taskId, expectedVersion, content } of changes) {
          rows.set(`todo.${taskId}`, { version: expectedVersion + 1,
            value: content.t === 'encrypted' ? unseal(content.c) : content.v });
        }
        rows.delete(key);
        return { status: 200, body: { deleted: true } };
      }
      if (method === 'PUT') {
        if (options.childOnly && options.access === 'view') return { status: 404, body: { error: 'task_not_found' } };
        const written = body as { expectedVersion?: number; content: { t: string; v?: unknown; c?: string } };
        if (written.expectedVersion !== undefined && written.expectedVersion !== current.version) {
          return { status: 409, body: { error: 'task_version_conflict' } };
        }
        const value = written.content.t === 'encrypted' ? unseal(written.content.c!) : written.content.v;
        if (options.childOnly && TodoItemV1StoredSchema.parse(value).state === 'started') {
          return { status: 403, body: { error: 'task_access_forbidden' } };
        }
        current.value = value;
        current.version++;
      }
      return { status: 200, body: resource(id, current) };
    },
  }, rows, viewer, options.linkedEvidence, options.spending);
  const previews: unknown[] = [];
  const notices: string[] = [];
  const opened: string[] = [];
  const host = {
    executeAction: async (id: string, input: unknown) => {
      if (id === TRIAGE_TASKS_DELETE_ACTION_LOCAL_ID_V1) {
        previews.push((input as { expected: unknown }).expected);
        if (options.conflictOnDelete !== false && previews.length === 1) {
          rows.set('todo.other', { value: task('other', 'Renamed job'), version: 4 });
        }
        return f.kit.invokeAction(id, projectNativeJsonValueForTransport(input));
      }
      return f.invoke(id, input);
    },
    notify: async (message: string) => { notices.push(message); },
    openSurface: async (_destination: unknown, _input: unknown, options?: { subPath?: string }) => {
      const selected = parseTriageRouteSubPathV1(options?.subPath).selection;
      if (selected !== undefined && selected !== null) opened.push(selected.entryId);
    },
  } as Pick<PluginUiHostApi, 'executeAction' | 'notify' | 'openSurface'>;
  return { ...f, ref, viewer, requests, network, previews, notices, opened, host,
    readStored: (id: string) => TodoItemV1StoredSchema.parse(rows.get(`todo.${id}`)?.value) };
}

export const taskTakeRefusalCases = [
  ['claimed', 'Someone else took this task first. Nothing was sent.'],
  ['changed', 'This task changed meanwhile. Nothing was sent. Look at it, then try again.'],
  ['waiting', 'This task still waits for another one. Nothing was sent.'],
  ['review', 'Ready for review'],
  ['finished', 'Done'],
] as const;

export function makeTaskStartRefuse(
  graph: Awaited<ReturnType<typeof graphFixture>>, id: string, refusal: typeof taskTakeRefusalCases[number][0],
) {
  const task = graph.readStored(id);
  const row = graph.rows.get(`todo.${id}`)!;
  if (refusal === 'changed') row.version++;
  else if (refusal === 'claimed') row.value = bindTodoClaimV1(task, { sessionId: 'other-worker' }, 4);
  else if (refusal === 'waiting') {
    const blockerTarget = task.parentId ?? id;
    const target = graph.rows.get(`todo.${blockerTarget}`)!;
    target.value = { ...graph.readStored(blockerTarget), blockedBy: ['destination'] };
  } else row.value = transitionTodoItemV1(task, refusal === 'review' ? 'ready_for_review' : 'completed', 4);
}
