import { answerReader } from '../json/storedReadSchema.js';
import { AccountScopedWritePolicyChangedResponseSchema } from '../account/encryptionMode.js';
import { encodeBase64 } from '../crypto/base64.js';
import { ENCRYPTED_DATA_KEY_V1_BYTES } from '../crypto/encryptedDataKeyEnvelopeV1.js';
import { readRecord } from '../inputs/inputRecords.js';
import { retainStoredFields } from '../json/retainStoredFields.js';
import { AccountRecipientKeyUnavailableError, prepareOwedResourceRecipientKeysV1, refreshOwnResourceKeyCopyV1, requireOwnAccountSealRecipientV1, sealResourceRecipientKeyEnvelopesV1, runResourceRecipientKeyPreparationV1, type VerifyResourceRecipientV1 } from '../teams/resourceRecipientKeyPreparationV1.js';
import type { ItemRecipientAdmissionV1 } from '../teams/itemShareRecordV1.js';
import type { PrincipalRefV1 } from '../teams/principal.js';
import type { ResourceAccessLevelV1 } from '../teams/resourceGrantAccessV1.js';
import { TodoItemV1StoredSchema, type TodoItemV1, type TodoSessionLinkJsonPortV1 } from './todoSessionLinkV1.js';
import {
  TASK_EXACT_READ_CONTENT_WITHHELD_REASON_V1, TASK_RESOURCE_DELETE_SUFFIX_V1, buildTaskAddressKeyV1, TaskResourceV1Schema, TaskResourcesListResponseV1Schema, TaskResourceDeleteResponseV1Schema, TaskAccessGrantsListResponseV1Schema,
  TaskAccessGrantMutationResponseV1Schema, TaskAccessRecipientCensusResponseV1Schema,
  TaskPlanBatchSuccessV1Schema, TaskPlanBatchFailureV1Schema,
  type TaskPlanBatchRequestV1, type TaskPlanBatchSuccessV1,
  TaskRecipientKeyEnvelopeCommitResponseV1Schema, TaskResourceErrorResponseV1Schema, TaskOwedRecipientCensusPageV1Schema,
  type TaskResourceV1, type TaskResourceAddressV1, type TaskAccessGrantSetRequestV1, type TaskResourceContentV1, type TaskResourceSelectionV1,
  type TaskResourceAskEventV1, type TaskResourcePromotionV1, type TaskAccessRecipientCensusResponseV1,
} from './taskResourceV1.js';

export class TaskResourceClientErrorV1 extends Error {
  constructor(readonly code: string, readonly outcome: 'refused' | 'failed' | 'uncertain' = 'refused', readonly key?: string) { super(code); this.name = 'TaskResourceClientError'; }
}
/** HTTP and platform crypto are the only adapters; task semantics remain in the Todo owner. */
export type TaskResourceClientOptionsV1 = Readonly<{
  accountId: string;
  /** This invocation's admitted sign-in has no local content key. Only the exact read can report presence using a Home row. */
  contentKeyWithheld?: boolean;
  admitPlainItem?: (own: boolean) => void;
  readHomeId?: () => string | null | undefined | Promise<string | null | undefined>;
  requireCurrent: () => void;
  signal?: AbortSignal;
  request: (request: Readonly<{ method: 'GET' | 'PUT' | 'POST' | 'DELETE'; path: string; body?: unknown }>) => Promise<Readonly<{ status: number; body: unknown }>>;
  crypto: Readonly<{
    randomBytes: (length: number) => Uint8Array;
    openAccount: (ciphertext: string) => Promise<Readonly<{ value: unknown }>>;
    sealAccount: (value: unknown) => Promise<string>;
    openKey: (envelope: string) => Promise<Uint8Array | null>;
    /** The X-Wing public key this device derives from its own current recovery key. */
    readOwnXWingPublicKey?: () => Promise<Uint8Array | null | undefined>;
    open: (ciphertext: string, key: Uint8Array) => Promise<unknown>;
    seal: (value: unknown, key: Uint8Array) => Promise<string>;
  }>;
}>;
/** Whom the person chose for each Task, by its address key. The Home's list alone never gives anybody a key. */
export type TaskRecipientAdmissionsV1 = (taskAddressKey: string) => ItemRecipientAdmissionV1;
export type OpenedTaskResourceV1 = Readonly<{
  resource: TaskResourceV1;
  todo: TodoItemV1;
  /** Admitted storage content carried through writes. Views use todo. */
  storedTodo: unknown;
  dataKey: Uint8Array | null;
}>;
function fail(code: string): never { throw new TaskResourceClientErrorV1(code); }
export async function openTaskResourceContentV1(resource: TaskResourceV1,
  options: Pick<TaskResourceClientOptionsV1, 'accountId' | 'admitPlainItem' | 'crypto' | 'requireCurrent'>,
  contentKeyWithheld = false,
): Promise<OpenedTaskResourceV1> {
  let value: unknown;
  let dataKey: Uint8Array | null = null;
  if (resource.encryptionMode === 'plain') {
    options.admitPlainItem?.(resource.ownerAccountId === options.accountId);
    if (resource.content.t !== 'plain' || resource.encryptedDataKey !== null) fail('task_encryption_mode_mismatch');
    value = resource.content.v;
  } else {
    if (resource.content.t !== 'encrypted') fail('task_encryption_mode_mismatch');
    if ('k' in resource.content) {
      if (!resource.encryptedDataKey) fail('recipient_key_pending');
      if (contentKeyWithheld) fail(TASK_EXACT_READ_CONTENT_WITHHELD_REASON_V1);
      dataKey = await options.crypto.openKey(resource.encryptedDataKey);
      if (!dataKey || dataKey.length !== ENCRYPTED_DATA_KEY_V1_BYTES) fail(TASK_EXACT_READ_CONTENT_WITHHELD_REASON_V1);
      value = await options.crypto.open(resource.content.c, dataKey);
    } else {
      if (resource.ownerAccountId !== options.accountId || resource.encryptedDataKey !== null) fail('task_encryption_mode_mismatch');
      if (contentKeyWithheld) fail(TASK_EXACT_READ_CONTENT_WITHHELD_REASON_V1);
      value = (await options.crypto.openAccount(resource.content.c)).value;
    }
  }
  options.requireCurrent();
  const parsed = TodoItemV1StoredSchema.safeParse(value);
  if (!parsed.success || parsed.data.id !== resource.taskId) fail('task_content_invalid');
  return { resource, todo: parsed.data, storedTodo: value, dataKey };
}
export async function sealTaskResourceContentV1(current: Pick<OpenedTaskResourceV1, 'resource' | 'dataKey'>, value: TodoItemV1,
  crypto: TaskResourceClientOptionsV1['crypto']): Promise<TaskResourceContentV1> {
  if (current.resource.encryptionMode === 'plain') return { t: 'plain', v: value };
  return current.dataKey ? { t: 'encrypted', k: 'task', c: await crypto.seal(value, current.dataKey) }
    : { t: 'encrypted', c: await crypto.sealAccount(value) };
}
export function bindTaskResourcePathV1(address: TaskResourceAddressV1): string {
  return `/v1/tasks/${encodeURIComponent(address.ownerAccountId)}/${encodeURIComponent(address.taskId)}`;
}
function isUnknownRoute(status: number, body: unknown, method: string, path: string): boolean {
  if (status !== 404) return false;
  const detail = readRecord(body);
  return (detail.error === 'Not found' && detail.method === method && detail.path === path)
    || (detail.statusCode === 404 && detail.error === 'Not Found' && typeof detail.message === 'string'
      && detail.message.startsWith('Route ') && detail.message.endsWith(' not found'));
}

/** Derive delivery from committed content operands, never from a caller-authored notice. */
export function projectTaskResourceAskEventV1(previous: TodoItemV1['ask'], next: TodoItemV1['ask'],
  explicitTakeBack = false): TaskResourceAskEventV1 | undefined {
  if (!next) {
    if (!previous) return undefined;
    if (!previous.answer) return { kind: 'taken_back', accountId: previous.to };
    // Ordinary reassignment can also clear an answered ask. Only a withdrawal should deliver this update.
    if (explicitTakeBack && previous.answer === 'taken') return { kind: 'taken_back', accountId: previous.to, wasTaken: true };
    return undefined;
  }
  if (!previous || next.to !== previous.to || next.by !== previous.by || next.at !== previous.at) {
    return next.answer ? undefined : { kind: 'asked', accountId: next.to,
      ...(next.reviewHandover ? { reviewId: next.reviewHandover.reviewId } : {}),
      // Only a Give that carries a Review names whom it replaces; the ordinary Give keeps its request.
      ...(previous && !previous.answer && previous.to !== next.to && (previous.reviewHandover || next.reviewHandover)
        ? { replacesAccountId: previous.to } : {}),
    };
  }
  if (!previous.answer && next.answer) return { kind: next.answer, accountId: next.by };
  return undefined;
}

export function createTaskResourceClientV1(options: TaskResourceClientOptionsV1) {
  const request = async (method: 'GET' | 'PUT' | 'POST' | 'DELETE', path: string, body?: unknown) => {
    options.requireCurrent();
    const mutating = method === 'PUT' || method === 'DELETE' || path.endsWith('/recipients/commit') || path === '/v1/tasks/batch';
    let response: Awaited<ReturnType<TaskResourceClientOptionsV1['request']>>;
    try { response = await options.request({ method, path, ...(body === undefined ? {} : { body }) }); }
    catch (error) {
      const code = error !== null && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : 'task_storage_unavailable';
      throw new TaskResourceClientErrorV1(code, mutating ? 'uncertain' : 'failed');
    }
    options.requireCurrent();
    if (isUnknownRoute(response.status, response.body, method, path)) fail('task_resource_unsupported');
    if (response.status < 200 || response.status >= 300) {
      const refusal = answerReader(path === '/v1/tasks/batch' ? TaskPlanBatchFailureV1Schema : TaskResourceErrorResponseV1Schema).safeParse(response.body);
      if (refusal.success) throw new TaskResourceClientErrorV1(refusal.data.error, 'refused',
        'key' in refusal.data && typeof refusal.data.key === 'string' ? refusal.data.key : undefined);
      const policy = AccountScopedWritePolicyChangedResponseSchema.safeParse(response.body);
      if (policy.success) fail(policy.data.error);
      throw new TaskResourceClientErrorV1('task_storage_unavailable', mutating ? 'uncertain' : 'failed');
    }
    return response.body;
  };
  const open = (resource: TaskResourceV1) => openTaskResourceContentV1(resource, options);
  const readResource = async (address: TaskResourceAddressV1) => {
    const resource = answerReader(TaskResourceV1Schema).parse(await request('GET', bindTaskResourcePathV1(address)));
    if (resource.ownerAccountId !== address.ownerAccountId || resource.taskId !== address.taskId) fail('task_content_invalid');
    return resource;
  };
  const read = async (address: TaskResourceAddressV1) => open(await readResource(address));
  const readExact = async (address: TaskResourceAddressV1) => {
    const resource = await readResource(address);
    try {
      const task = await openTaskResourceContentV1(resource, options, options.contentKeyWithheld);
      return { kind: 'opened' as const, task };
    } catch (error) {
      if (!options.contentKeyWithheld || resource.encryptionMode !== 'e2ee' || !(error instanceof TaskResourceClientErrorV1)
        || error.code !== TASK_EXACT_READ_CONTENT_WITHHELD_REASON_V1) throw error;
      options.requireCurrent();
      return { kind: 'present_content_withheld' as const, address, reason: TASK_EXACT_READ_CONTENT_WITHHELD_REASON_V1 };
    }
  };
  const list = async (filter?: Readonly<{ ownerAccountId?: string; selection?: TaskResourceSelectionV1 }>) => {
    const selection = filter?.selection;
    const result = TaskResourcesListResponseV1Schema.parse(await request('GET', selection === undefined ? '/v1/tasks'
      : `/v1/tasks?selection=${encodeURIComponent(JSON.stringify(selection))}`));
    // Older servers can ignore unknown query fields. Never open their inventory
    // or mistake it for a selected answer.
    if (selection !== undefined && result.selectionApplied !== true) throw new TaskResourceClientErrorV1('task_selection_unsupported', 'failed');
    const resources = result.tasks.filter(task => filter?.ownerAccountId === undefined || task.ownerAccountId === filter.ownerAccountId);
    const opened = await Promise.allSettled(resources.map(open));
    // Per-row failures must not swallow the invocation's Account/currentness refusal.
    options.requireCurrent();
    const tasks: OpenedTaskResourceV1[] = [];
    const unavailableTasks = (result.unavailableTasks ?? []).filter(task => filter?.ownerAccountId === undefined || task.ownerAccountId === filter.ownerAccountId);
    opened.forEach((outcome, index) => {
      if (outcome.status === 'fulfilled') tasks.push(outcome.value);
      else {
        const resource = resources[index]!;
        const code = readRecord(outcome.reason).code;
        const reason = code === TASK_EXACT_READ_CONTENT_WITHHELD_REASON_V1 ? code : 'task_content_invalid';
        unavailableTasks.push({ ownerAccountId: resource.ownerAccountId, taskId: resource.taskId,
          error: 'task_content_unavailable', reason });
      }
    });
    return { tasks, unavailableTasks };
  };
  const save = async (current: OpenedTaskResourceV1, todo: TodoItemV1, expectedVersion = current.resource.version,
    ask: TaskResourceAskEventV1 | null = projectTaskResourceAskEventV1(current.todo.ask, todo.ask) ?? null) => {
    const { resource, dataKey } = current;
    const storedTodo = retainStoredFields(current.storedTodo, current.todo, todo);
    const content = await sealTaskResourceContentV1(current, storedTodo, options.crypto);
    const write = () => request('PUT', bindTaskResourcePathV1(resource), { expectedVersion, content, ...(ask ? { ask } : {}) });
    const result = answerReader(TaskResourceV1Schema).parse(await write().catch(async error => {
      // The Home refuses, before writing, an owner whose stored key wrap predates their recovery key. Refresh it, then write once.
      if (!dataKey || resource.access !== 'owner' || !(error instanceof TaskResourceClientErrorV1) || error.code !== 'task_content_unavailable') throw error;
      // Another device or this App's own repair may refresh it first. The Task key stays the same, so the write goes on.
      await refreshOwnKeyCopy(resource, dataKey, (await census(resource)).recipients).catch(cause => {
        if (!(cause instanceof TaskResourceClientErrorV1) || cause.code !== 'task_data_key_changed') throw cause;
      });
      return await write();
    }));
    if (result.ownerAccountId !== resource.ownerAccountId || result.taskId !== resource.taskId) fail('task_content_invalid');
    return { resource: result, todo, storedTodo, dataKey };
  };
  const grants = async (address: TaskResourceAddressV1) => answerReader(TaskAccessGrantsListResponseV1Schema).parse(await request('GET', `${bindTaskResourcePathV1(address)}/grants`));
  const census = async (address: TaskResourceAddressV1, principal?: PrincipalRefV1) => {
    const result = answerReader(TaskAccessRecipientCensusResponseV1Schema).parse(await request('POST', `${bindTaskResourcePathV1(address)}/recipients/census`, principal ? { principal } : {}));
    if (result.ownerAccountId !== address.ownerAccountId || result.taskId !== address.taskId) fail('task_content_invalid');
    return result;
  };
  const prepareRecipientKeys = async (input: Pick<Parameters<typeof sealResourceRecipientKeyEnvelopesV1>[0],
    'dataKey' | 'recipients' | 'admits' | 'replaceExisting' | 'verifyRecipient'>) => {
    const homeId = await options.readHomeId?.();
    try {
      return await sealResourceRecipientKeyEnvelopesV1({ ...input, homeId: homeId ?? undefined,
        actor: { accountId: options.accountId, readXWingPublicKey: options.crypto.readOwnXWingPublicKey },
        purpose: 'task', randomBytes: options.crypto.randomBytes });
    } catch (error) {
      if (error instanceof AccountRecipientKeyUnavailableError) fail(error.code);
      throw error;
    }
  };
  /** Opening a Task checks that its content carries this Task's id, so the key that opened it is this Task's key. */
  const prepareOpened = (current: Pick<OpenedTaskResourceV1, 'resource' | 'dataKey'>, admits: ItemRecipientAdmissionV1,
    readCensus = () => census(current.resource), verifyRecipient?: VerifyResourceRecipientV1) => runResourceRecipientKeyPreparationV1({
    purpose: 'task',
    dataKey: current.dataKey, openedDataEncryptionKey: current.resource.encryptedDataKey,
    randomBytes: options.crypto.randomBytes, readCensus,
    validateIdentity: () => {}, signal: options.signal, prepare: input => prepareRecipientKeys({ ...input, admits, verifyRecipient }),
    dataKeyChangedError: () => new TaskResourceClientErrorV1('task_data_key_changed'),
    commit: async body => answerReader(TaskRecipientKeyEnvelopeCommitResponseV1Schema).parse(await request('POST', `${bindTaskResourcePathV1(current.resource)}/recipients/commit`, body)),
  });
  /** Reseal the owner's own copy of a Task key to their current recovery key, pinned to the key this device holds. */
  const refreshOwnKeyCopy = async (resource: TaskResourceV1, dataKey: Uint8Array,
    recipients: TaskAccessRecipientCensusResponseV1['recipients']) => {
    const { content, encryptedDataKey, taskId } = resource;
    if (content.t !== 'encrypted' || !encryptedDataKey) fail('task_encryption_mode_mismatch');
    const [homeId, xWingPublicKey] = await Promise.all([options.readHomeId?.(), options.crypto.readOwnXWingPublicKey?.()]);
    if (!homeId || !xWingPublicKey) fail('resource_encryption_material_unavailable');
    const ownRecipient = await requireOwnAccountSealRecipientV1({ homeId, own: { accountId: options.accountId, xWingPublicKey },
      signedXWingRecipient: recipients.find(recipient => recipient.recipientAccountId === options.accountId)?.signedXWingRecipient });
    await refreshOwnResourceKeyCopyV1({ purpose: 'task', dataKey, openedDataEncryptionKey: encryptedDataKey, ownRecipient,
      opensContent: async key => {
        const opened = TodoItemV1StoredSchema.safeParse(await options.crypto.open(content.c, key).catch(() => null));
        return opened.success && opened.data.id === taskId;
      },
      randomBytes: options.crypto.randomBytes, signal: options.signal,
      commit: async body => answerReader(TaskRecipientKeyEnvelopeCommitResponseV1Schema).parse(await request('POST', `${bindTaskResourcePathV1(resource)}/recipients/commit`, body)) });
  };
  // The caller can pair promotion with another write in the same server transaction.
  const preparePromotion = async (current: OpenedTaskResourceV1,
    share?: Readonly<{ principal: PrincipalRefV1; admits: ItemRecipientAdmissionV1 }>): Promise<{
    promotion: TaskResourcePromotionV1; dataKey: Uint8Array;
  }> => {
    const { resource, storedTodo } = current;
    if (resource.ownerAccountId !== options.accountId || resource.access !== 'owner') fail('task_access_forbidden');
    if (resource.encryptionMode !== 'e2ee' || current.dataKey) fail('task_encryption_mode_mismatch');
    const prospective = await census(resource, share?.principal);
    const dataKey = options.crypto.randomBytes(ENCRYPTED_DATA_KEY_V1_BYTES);
    try {
      const prepared = await prepareRecipientKeys({ dataKey, recipients: prospective.recipients, replaceExisting: true,
        admits: accountId => accountId === options.accountId || share?.admits(accountId) === true });
      const ownerKeyEnvelope = prepared.find(item => item.recipientAccountId === resource.ownerAccountId);
      if (!ownerKeyEnvelope) fail('recipient_key_unavailable');
      const c = await options.crypto.seal(storedTodo, dataKey);
      options.requireCurrent();
      return { dataKey, promotion: {
        expectedVersion: resource.version, content: { t: 'encrypted', k: 'task', c }, ownerKeyEnvelope,
        recipientKeyEnvelopes: prepared.filter(item => item.recipientAccountId !== resource.ownerAccountId),
      } };
    } catch (error) {
      dataKey.fill(0);
      throw error;
    }
  };
  const share = async (address: TaskResourceAddressV1, principal: PrincipalRefV1, accessLevel: ResourceAccessLevelV1,
    admissions: TaskRecipientAdmissionsV1) => {
    const current = await read(address);
    const admits = admissions(buildTaskAddressKeyV1(address));
    const body: TaskAccessGrantSetRequestV1 = { principal, accessLevel };
    if (current.resource.encryptionMode === 'e2ee' && !current.dataKey) {
      const prepared = await preparePromotion(current, { principal, admits });
      prepared.dataKey.fill(0);
      body.promotion = prepared.promotion;
    }
    const { changed } = answerReader(TaskAccessGrantMutationResponseV1Schema)
      .parse(await request('PUT', `${bindTaskResourcePathV1(address)}/grants`, body));
    try {
      // Open the Task after the grant write so delivery uses the owner copy stored at that point.
      const shared = await read(address);
      if (current.dataKey) await prepareOpened(shared, admits);
      return { ...shared, changed };
    } catch (error) {
      throw new TaskResourceClientErrorV1(error instanceof TaskResourceClientErrorV1 ? error.code : 'task_storage_unavailable', 'uncertain');
    }
  };
  const unshare = async (address: TaskResourceAddressV1, principal: PrincipalRefV1) => {
    return answerReader(TaskAccessGrantMutationResponseV1Schema)
      .parse(await request('DELETE', `${bindTaskResourcePathV1(address)}/grants`, { principal }));
  };
  /**
   * The owner's later-member repair, run on the membership-change wake: the server's owed census pages only
   * owned keyed Tasks that owe an envelope. Whoever the owner's record admits gets one; everybody else keeps waiting.
   * Nothing owed costs one request, the record is read once per pass, and a Task that delivers is read once, because
   * its content has to name it before its key goes to anybody.
   */
  const prepareOwed = (readAdmissions: () => Promise<TaskRecipientAdmissionsV1>, onOwnerRefreshDeferred: () => void) => {
    let admissions: Promise<TaskRecipientAdmissionsV1> | undefined;
    return prepareOwedResourceRecipientKeysV1({ signal: options.signal,
      readOwedPage: async cursor => answerReader(TaskOwedRecipientCensusPageV1Schema).parse(await request('GET',
        cursor === null ? '/v1/tasks/recipients/owed' : `/v1/tasks/recipients/owed?cursor=${encodeURIComponent(cursor)}`)),
      prepare: async (owed, verifyRecipient) => {
        if (owed.ownerAccountId !== options.accountId) return;
        const isOwner = (recipient: typeof owed.recipients[number]) => recipient.recipientAccountId === owed.ownerAccountId;
        const refreshesOwner = owed.recipients.some(isOwner);
        const admits = owed.recipients.every(isOwner) ? () => false : (await (admissions ??= readAdmissions()))(buildTaskAddressKeyV1(owed));
        const delivers = owed.recipients.some(recipient => !isOwner(recipient) && admits(recipient.recipientAccountId));
        if (!delivers && !refreshesOwner) return;
        let current: OpenedTaskResourceV1 | null = null;
        try {
          current = await read({ ownerAccountId: owed.ownerAccountId, taskId: owed.taskId });
          if (delivers) await prepareOpened(current, admits, async () => owed, verifyRecipient);
        } catch (error) {
          current?.dataKey?.fill(0);
          options.signal?.throwIfAborted();
          if (refreshesOwner) onOwnerRefreshDeferred();
          if (delivers) throw error;
          return;
        }
        // Last, because the other recipients' commit compares against the copy that is stored now.
        try { if (refreshesOwner && current.dataKey) await refreshOwnKeyCopy(current.resource, current.dataKey, owed.recipients); }
        catch {
          options.signal?.throwIfAborted();
          // A deferred owner refresh has its own outcome, independent of recipient delivery.
          onOwnerRefreshDeferred();
        } finally { current.dataKey?.fill(0); }
      },
    });
  };
  const remove = async (current: OpenedTaskResourceV1, changes: readonly {
    current: OpenedTaskResourceV1; todo: TodoItemV1;
  }[]) => {
    const sealed = await Promise.all(changes.map(async ({ current: child, todo }) => {
      const storedTodo = retainStoredFields(child.storedTodo, child.todo, todo);
      return {
        taskId: child.resource.taskId,
        expectedVersion: child.resource.version,
        content: await sealTaskResourceContentV1(child, storedTodo, options.crypto),
      };
    }));
    const result = answerReader(TaskResourceDeleteResponseV1Schema).safeParse(await request(
      'DELETE', bindTaskResourcePathV1(current.resource) + TASK_RESOURCE_DELETE_SUFFIX_V1,
      { expectedVersion: current.resource.version, changes: sealed },
    ));
    if (!result.success) throw new TaskResourceClientErrorV1('task_receipt_incomplete', 'uncertain');
    return result.data;
  };
  const savePlanBatch = async ({ root, writes, index, checks, removals }: Readonly<{
    root: OpenedTaskResourceV1;
    writes: readonly { todo: TodoItemV1; current?: OpenedTaskResourceV1 }[];
    index: { value: unknown; version: number };
    checks: NonNullable<TaskPlanBatchRequestV1['checks']>;
    removals: TaskPlanBatchRequestV1['removals'];
  }>): Promise<TaskPlanBatchSuccessV1> => {
    const sealOwn = (value: unknown) => root.resource.encryptionMode === 'plain' ? { t: 'plain' as const, v: value }
      : options.crypto.sealAccount(value).then(c => ({ t: 'encrypted' as const, c }));
    const body: TaskPlanBatchRequestV1 = {
      writes: await Promise.all(writes.map(async ({ todo, current }) => ({
        taskId: todo.id, expectedVersion: current?.resource.version ?? -1,
        content: current ? await sealTaskResourceContentV1(current, retainStoredFields(current.storedTodo, current.todo, todo), options.crypto)
          : await sealOwn(todo),
      }))),
      index: { expectedVersion: index.version,
        value: encodeBase64(new TextEncoder().encode(JSON.stringify(await sealOwn(index.value)))) },
      checks, removals,
    };
    const response = answerReader(TaskPlanBatchSuccessV1Schema).safeParse(await request('POST', '/v1/tasks/batch', body));
    if (!response.success) throw new TaskResourceClientErrorV1('task_receipt_incomplete', 'uncertain');
    return response.data;
  };
  return { read, readExact, list, save, savePlanBatch, remove, grants, census, share, unshare, prepareOwed, preparePromotion,
    prepare: async (address: TaskResourceAddressV1, admissions: TaskRecipientAdmissionsV1) =>
      prepareOpened(await read(address), admissions(buildTaskAddressKeyV1(address))) };
}
export type TaskResourceClientV1 = ReturnType<typeof createTaskResourceClientV1>;

/** The existing link CAS loop owns semantic merge; this adapter only routes the admitted row. */
export function createTaskResourceSessionLinkPortV1(client: TaskResourceClientV1, address: TaskResourceAddressV1,
  personal?: Readonly<{ accountId: string; port: TodoSessionLinkJsonPortV1 }>): TodoSessionLinkJsonPortV1 {
  let current: OpenedTaskResourceV1 | null = null;
  let personalStorage = false;
  return {
    read: async () => {
      try {
        current = await client.read(address);
        personalStorage = personal?.accountId === address.ownerAccountId && !current.dataKey;
        // A personal write bypasses resource save, so its CAS loop needs the admitted storage value.
        return { value: personalStorage ? current.storedTodo : current.todo, version: current.resource.version };
      }
      catch (error) {
        if (!(error instanceof TaskResourceClientErrorV1) || error.code !== 'task_resource_unsupported' || personal?.accountId !== address.ownerAccountId) throw error;
        personalStorage = true; return personal.port.read();
      }
    },
    compareAndSet: async (value, version) => {
      if (personalStorage && personal) return personal.port.compareAndSet(value, version);
      if (!current || current.resource.version !== version) fail('task_content_invalid');
      try {
        current = await client.save(current, TodoItemV1StoredSchema.parse(value));
        return { success: true, version: current.resource.version };
      } catch (error) {
        if (!(error instanceof TaskResourceClientErrorV1) || error.code !== 'task_version_conflict') throw error;
        current = await client.read(address);
        return { success: false, value: current.todo, version: current.resource.version };
      }
    },
  };
}
