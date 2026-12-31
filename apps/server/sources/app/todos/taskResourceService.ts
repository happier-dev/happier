import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { ACCOUNT_SCOPED_BLOB_V2_PREFIX } from '@happier-dev/protocol/crypto/accountScopedCipherEnvelope';
import { ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import * as privacyKit from 'privacy-kit';
import type { TaskResourceAddressV1, TaskResourceContentV1, TaskResourceV1, TaskResourceErrorV1,
    TaskResourceMutateRequestV1, TaskResourcesListResponseV1, TaskResourceUnavailableV1, TaskResourceSelectionV1 } from '@happier-dev/protocol/actions/internalTaskActions';
import type { TaskResourceDeleteRequestV1, TaskResourceDeleteResponseV1Schema } from '@happier-dev/protocol/actions/internalTaskActions';
import { derivePrivateArtifactSourceIdV1 } from '@happier-dev/protocol/artifacts/idScope';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { retireAccountNoticeInTx } from '@/app/artifacts/artifactWriteService';
import { writeAccountNoticeInTx } from '@/app/activity/writeAccountNotice';
import { inTx, inReadSnapshot, type Tx } from '@/storage/inTx';
import { acquireUserKvRowLockInTx, applyUserKvMutationsInTx } from '@/app/kv/kvMutate';
import { assertAndClassifyAccountJsonKvStoredContentMatchesAccountMode, assertAccountJsonKvMutationStoredContent,
    AccountJsonKvStoredContentModeMismatchError,
    type AccountJsonKvStoredContentClassification } from '@/app/kv/accountJsonKvStoredContent';
import { acquireAccountEncryptionTransitionFenceInTx, type ReadyAccountEncryptionTransitionFence } from '@/app/encryption/accountEncryptionTransition';
import { areAccountScopedWritesAllowedForFence } from '@/app/encryption/accountScopedWritePolicy';
import { deriveAccountRecipientEnvelopeReadinessFromRow, type AccountRecipientEnvelopeReadiness } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { RECIPIENT_READINESS_SELECT, type RecipientReadinessRow } from '@/app/session/encryption/sessionDataKeyRecipientProjection';
import { backgroundDeliveryAuthentication, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { mergeResourceGrantArmPages, resourceGrantPageAccessArms, projectResourceRecipientEnvelope,
    readResourceGrantPrincipalAudienceInTx, resolveResourceGrantAudienceFromFacts, type ResourceGrantAccess, type ResourceGrantAccessDecision } from '@/app/teams/resourceGrantAccess';
import type { Prisma } from '@prisma/client';
import { readTodoResponsibleAccountIdV1, TodoItemV1StoredSchema } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import { ACCOUNT_DISPLAY_PROFILE_SELECT, projectAccountDisplayProfileV1, resolveAccountDisplayLabelV1 } from '@/app/account/profile/accountDisplayProfile';
import { taskDiscussionId } from '@/app/discussions/taskDiscussionIdentity';
import { findTaskReviewHandoverRefusalInTx } from '@/app/reviews/reviewHandoverService';
import { taskAccessFactsSelect, taskCredentialFactsSelect, taskGrantFacts, resolveTaskGrantAdmissionsForRowsInTx, taskRowsWhere } from './taskGrantStorageAdapter';
import { cleanupDeletedTaskResourceInTx, publishTaskAudienceChangedInTx, publishTaskChangedInTx } from './taskChanges';

export type TaskResult<T> = Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; error: TaskResourceErrorV1 }>;
export type TaskActorInput = TaskResourceAddressV1 & Readonly<{ actorAccountId: string; authentication?: SessionAccessAuthentication }>;

function taskReadSelect(actorAccountId: string, options?: Readonly<{ includeFullAudience?: boolean }>) {
    return { ...taskCredentialFactsSelect(options?.includeFullAudience ? undefined : actorAccountId), id: true, key: true, value: true, version: true,
        account: { select: { ...ACCOUNT_DISPLAY_PROFILE_SELECT, encryptionMode: true } },
        keyEnvelopes: { where: { recipientAccountId: actorAccountId }, select: {
            recipientAccountId: true, encryptedDataKey: true, recipientContentPublicKeyFingerprint: true,
        } } } as const;
}

async function readTaskRowInTx(tx: Tx, input: TaskActorInput, options?: Readonly<{ includeFullAudience?: boolean }>) {
    if (input.taskId === 'index') return null;
    return tx.userKVStore.findFirst({ where: { accountId: input.ownerAccountId, key: `todo.${input.taskId}`, value: { not: null } },
        select: taskReadSelect(input.actorAccountId, options) });
}
type TaskReadRow = NonNullable<Awaited<ReturnType<typeof readTaskRowInTx>>>;
export interface TaskContext { row: TaskReadRow; access: ResourceGrantAccessDecision; }

/** Address metadata is not authority; the shared evaluator admits every request before content/CAS. */
export async function resolveTaskContextInTx(
    tx: Tx,
    input: TaskActorInput,
    options?: Readonly<{ includeFullAudience?: boolean }>,
): Promise<TaskResult<TaskContext>> {
    const row = await readTaskRowInTx(tx, input, options);
    if (!row) return { ok: false, error: 'task_not_found' };
    const admissions = await resolveTaskGrantAdmissionsForRowsInTx(tx, [row], {
        actorAccountId: input.actorAccountId, authentication: input.authentication ?? backgroundDeliveryAuthentication(),
    });
    const admitted = admissions.get(row.id);
    if (!admitted) return { ok: false, error: 'task_not_found' };
    return admitted.ok ? { ok: true, value: { row, access: admitted.value } } : admitted;
}

/** Projection preserves legacy ciphertext; the server never opens or reseals task content. */
export function projectTaskContent(
    context: Readonly<{ row: Readonly<{ key: string; value: Uint8Array | null }>; access: Pick<ResourceGrantAccess, 'encryptionMode'> }>,
): { content: TaskResourceContentV1; legacyCiphertext: boolean; classification: AccountJsonKvStoredContentClassification } | null {
    const { row, access } = context;
    if (!row.value || !access.encryptionMode) return null;
    try {
        const result = assertAndClassifyAccountJsonKvStoredContentMatchesAccountMode({
            key: row.key, value: row.value, accountMode: access.encryptionMode, usage: 'task_resource',
        });
        if (result.classification.domain === 'generic') return null;
        if (result.classification.representation === 'legacy_encrypted') {
            return { content: { t: 'encrypted', c: privacyKit.encodeBase64(row.value) }, legacyCiphertext: true, classification: result.classification };
        }
        if (result.classification.representation === 'malformed_marker' || result.decoded === undefined) return null;
        return { content: result.decoded, legacyCiphertext: false, classification: result.classification };
    } catch { return null; }
}

type TaskCallerReadiness = Readonly<{ account: RecipientReadinessRow; readiness: AccountRecipientEnvelopeReadiness;
    currentRecipient?: Parameters<typeof projectResourceRecipientEnvelope>[3] }>;
async function readTaskCallerInTx(tx: Tx, actorAccountId: string, requiresCurrentRecipient: boolean): Promise<TaskCallerReadiness | null> {
    const account = await tx.account.findUnique({ where: { id: actorAccountId }, select: RECIPIENT_READINESS_SELECT });
    if (!account) return null;
    const currentRecipient = requiresCurrentRecipient ? (await readCurrentAccountResourceRecipientsInTx(tx, [actorAccountId])).get(actorAccountId) : undefined;
    return { account, readiness: deriveAccountRecipientEnvelopeReadinessFromRow(account), currentRecipient };
}

function projectTaskForCaller(context: TaskContext, actor?: TaskCallerReadiness | null,
    projection = projectTaskContent(context)): TaskResult<TaskResourceV1> {
    const { row, access } = context;
    const content = projection?.content;
    if (!content || !access.encryptionMode) return { ok: false, error: 'task_content_unavailable' };
    let encryptedDataKey: string | null = null;
    if (content.t === 'encrypted' && 'k' in content && content.k === 'task') {
        const envelope = row.keyEnvelopes[0];
        const key = actor && envelope ? projectResourceRecipientEnvelope(actor.account, envelope, actor.readiness, actor.currentRecipient) : null;
        if (!key) return { ok: false, error: 'task_content_unavailable' };
        encryptedDataKey = privacyKit.encodeBase64(key);
    } else if (content.t === 'encrypted' && access.level !== 'owner') {
        return { ok: false, error: 'task_content_unavailable' };
    }
    return { ok: true, value: { ownerAccountId: row.accountId, taskId: row.key.slice('todo.'.length),
        ownerDisplayName: resolveAccountDisplayLabelV1(projectAccountDisplayProfileV1(row.account, false)),
        version: row.version, content, access: access.level, encryptionMode: access.encryptionMode, encryptedDataKey,
        ...(access.matchedGrants.some(grant => grant.kind === 'account') ? { sharedByName: true as const } : {}) } };
}

/** Read the stored envelope for the admitted requester. */
export async function readTaskResourceInTx(tx: Tx, input: TaskActorInput): Promise<TaskResult<TaskResourceV1>> {
    const resolved = await resolveTaskContextInTx(tx, input);
    if (!resolved.ok) return resolved;
    const context = resolved.value;
    const actor = context.access.encryptionMode === 'e2ee'
        ? await readTaskCallerInTx(tx, input.actorAccountId,
            context.row.keyEnvelopes[0]?.encryptedDataKey[0] === ENCRYPTED_DATA_KEY_OTHER_TAG) : null;
    return projectTaskForCaller(context, actor);
}

/** Candidate selection and one captured readiness row avoid per-task database reads. */
export async function listTaskResourcesInTx(tx: Tx, actorAccountId: string, selection?: TaskResourceSelectionV1,
    authentication: SessionAccessAuthentication = backgroundDeliveryAuthentication(),
): Promise<TaskResult<TaskResourcesListResponseV1>> {
    if (selection?.tasks.length === 0) return { ok: true, value: { tasks: [], selectionApplied: true } };
    const access = resourceGrantPageAccessArms(actorAccountId, (_arm, grantWhere): Prisma.UserKVStoreWhereInput =>
        ({ grants: { some: grantWhere } }));
    const byOwner = new Map<string, string[]>();
    for (const task of selection?.tasks ?? []) {
        const keys = byOwner.get(task.ownerAccountId) ?? [];
        keys.push(`todo.${task.taskId}`);
        byOwner.set(task.ownerAccountId, keys);
    }
    // An exact selection is index-bounded by its owner keys, so one query may OR the arms.
    // Otherwise the whole visible set is the response: each arm reads its own rows through its own index.
    const arms: Prisma.UserKVStoreWhereInput[][] = selection === undefined ? [[access.owned], ...access.received.map(arm => [arm])]
        : [[{ OR: [access.owned, ...access.received] },
            { OR: [...byOwner].map(([accountId, keys]) => ({ accountId, key: { in: keys } })) }]];
    const armPages = [];
    for (const conditions of arms) {
        armPages.push(await tx.userKVStore.findMany({
            where: { ...taskRowsWhere, AND: conditions },
            select: { ...taskReadSelect(actorAccountId), updatedAt: true }, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        }));
    }
    const rows = mergeResourceGrantArmPages(armPages,
        (left, right) => right.updatedAt.getTime() - left.updatedAt.getTime() || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
    const admissions = await resolveTaskGrantAdmissionsForRowsInTx(tx, rows, { actorAccountId, authentication });
    const actor = rows.some(row => row.account.encryptionMode === 'e2ee' && admissions.get(row.id)?.ok)
        ? await readTaskCallerInTx(tx, actorAccountId, rows.some(row => admissions.get(row.id)?.ok
            && row.keyEnvelopes[0]?.encryptedDataKey[0] === ENCRYPTED_DATA_KEY_OTHER_TAG)) : null;
    const readiness = actor?.readiness;
    const tasks: TaskResourceV1[] = [];
    const unavailableTasks: TaskResourceUnavailableV1[] = [];
    for (const row of rows) {
        const admitted = admissions.get(row.id);
        if (!admitted?.ok) continue;
        const access = admitted.value;
        const context = { row, access };
        const projection = projectTaskContent(context);
        const result = projectTaskForCaller(context, actor, projection);
        if (result.ok) tasks.push(result.value);
        else {
            if (access.level === 'owner' && !projection) return result;
            unavailableTasks.push({ ownerAccountId: row.accountId, taskId: row.key.slice('todo.'.length),
                error: 'task_content_unavailable', reason: readiness?.status === 'unavailable' ? readiness.reason : 'recipient_key_pending' });
        }
    }
    return { ok: true, value: { tasks, ...(unavailableTasks.length ? { unavailableTasks } : {}),
        ...(selection === undefined ? {} : { selectionApplied: true }) } };
}

/** Declare all publication audiences before locking Task rows in key order. */
async function lockTaskMutationsInTx(
    tx: Tx,
    ownerAccountId: string,
    taskIds: readonly string[],
    additionalPrincipal?: PrincipalRefV1,
): Promise<ReadyAccountEncryptionTransitionFence | null> {
    if (taskIds.includes('index')) return null;
    const keys = taskIds.map(id => `todo.${id}`).sort();
    const requestedKeys = new Set(keys);
    const select = { ...taskAccessFactsSelect(), key: true, value: true };
    const rows = keys.length === 1
        ? [await tx.userKVStore.findUnique({ where: { accountId_key: { accountId: ownerAccountId, key: keys[0] } }, select })]
        : await tx.userKVStore.findMany({ where: { accountId: ownerAccountId, key: { in: keys } }, select });
    const audiences = new Map<string, readonly string[]>();
    for (const row of rows) {
        if (row?.accountId === ownerAccountId && requestedKeys.has(row.key)) {
            audiences.set(row.key, row.value === null ? [] : resolveResourceGrantAudienceFromFacts(taskGrantFacts(row)));
        }
    }
    if (audiences.size !== keys.length) return null;
    const additionalAudience = additionalPrincipal
        ? await readResourceGrantPrincipalAudienceInTx(tx, { ownerAccountId, principal: additionalPrincipal }) : [];
    await acquireAccountChangePublicationLocksInTx(tx,
        [ownerAccountId, ...additionalAudience, ...Array.from(audiences.values()).flat()],
        { includeSingleAccount: true });
    const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, ownerAccountId, 'content');
    if (fence.status !== 'ready') return null;
    for (const key of keys) {
        if (!await acquireUserKvRowLockInTx(tx, { accountId: ownerAccountId, key })) return null;
    }
    return fence;
}

/** Lock the existing owner row under the Account conversion boundary. */
export async function lockTaskMutationDetailsInTx(
    tx: Tx,
    input: TaskActorInput,
    additionalPrincipal?: PrincipalRefV1,
): Promise<ReadyAccountEncryptionTransitionFence | null> {
    return lockTaskMutationsInTx(tx, input.ownerAccountId, [input.taskId], additionalPrincipal);
}

/** Lock the existing owner row under the Account conversion boundary, without a second CAS implementation. */
export async function lockTaskMutationInTx(tx: Tx, input: TaskActorInput, additionalPrincipal?: PrincipalRefV1): Promise<boolean> {
    return (await lockTaskMutationDetailsInTx(tx, input, additionalPrincipal)) !== null;
}

/** Called with the Task mutation lock held and edit access already admitted. */
export async function allowsTaskReturnAtVersionInTx(
    tx: Tx,
    input: TaskActorInput,
    encryptionMode: NonNullable<ResourceGrantAccess['encryptionMode']>,
    expectedVersion: number | undefined,
): Promise<boolean> {
    if (expectedVersion === undefined) return false;
    const row = await tx.userKVStore.findUnique({
        where: { accountId_key: { accountId: input.ownerAccountId, key: `todo.${input.taskId}` } },
        select: { version: true, key: true, value: true },
    });
    if (!row?.value || row.version !== expectedVersion) return false;
    // The App verifies the responsible person in sealed Tasks against this revision.
    if (encryptionMode === 'e2ee') return true;
    const content = projectTaskContent({ row, access: { encryptionMode } })?.content;
    if (content?.t !== 'plain') return false;
    const task = TodoItemV1StoredSchema.safeParse(content.v);
    return task.success && readTodoResponsibleAccountIdV1(task.data) === input.actorAccountId;
}

async function writeTaskContentInTx(
    tx: Tx,
    context: TaskContext,
    expectedVersion: number,
    nextValue: Uint8Array | null,
    knownAudience?: readonly string[],
    replacingLegacyAccountCipherWithV2 = false,
): Promise<TaskResult<number>> {
    try {
        const applied = await applyUserKvMutationsInTx(tx, { uid: context.row.accountId }, [{ key: context.row.key,
            version: expectedVersion, value: nextValue === null ? null : privacyKit.encodeBase64(nextValue) }], (mutation, existing) => {
            assertAccountJsonKvMutationStoredContent({ key: mutation.key, persistedValue: existing?.value ?? null, nextValue,
                accountMode: context.access.encryptionMode, supportsCurrentProtocol: true, usage: 'task_resource',
                replacingLegacyAccountCipherWithV2 });
        });
        if (!applied.success) return { ok: false, error: 'task_version_conflict' };
    } catch (error) {
        if (error instanceof AccountJsonKvStoredContentModeMismatchError) return { ok: false, error: 'task_encryption_mode_mismatch' };
        throw error;
    }
    if (knownAudience) {
        await publishTaskAudienceChangedInTx(tx, {
            ownerAccountId: context.row.accountId,
            taskId: context.row.key.slice('todo.'.length),
            audience: knownAudience,
        });
    } else {
        await publishTaskChangedInTx(tx, context.row.id);
    }
    return { ok: true, value: expectedVersion + 1 };
}

type TaskMutationInput = TaskActorInput & Readonly<{ request: TaskResourceMutateRequestV1 }>;

/** Authorization precedes the canonical KV CAS, so denied callers never learn the current value/version. */
export async function mutateTaskResourceInTx(tx: Tx, input: TaskMutationInput): Promise<TaskResult<TaskResourceV1>> {
    const ask = input.request.ask;
    const recipient = ask ? { kind: 'account' as const, accountId: ask.accountId } : undefined;
    const fence = await lockTaskMutationDetailsInTx(tx, input, recipient);
    if (!fence) return { ok: false, error: 'task_not_found' };
    return mutateLockedTaskResourceInTx(tx, input, fence);
}

function canEditTask(access: TaskResourceV1['access']): boolean {
    return access !== 'view';
}

async function mutateLockedTaskResourceInTx(
    tx: Tx,
    input: TaskMutationInput,
    fence: ReadyAccountEncryptionTransitionFence,
): Promise<TaskResult<TaskResourceV1>> {
    const resolved = await resolveTaskContextInTx(tx, input, { includeFullAudience: true });
    if (!resolved.ok) return resolved;
    const context = resolved.value;
    if (!canEditTask(context.access.level)) return { ok: false, error: 'task_not_found' };
    if (!context.access.encryptionMode) return { ok: false, error: 'task_encryption_mode_mismatch' };
    const actor = context.access.encryptionMode === 'e2ee'
        ? await readTaskCallerInTx(tx, input.actorAccountId,
            context.row.keyEnvelopes[0]?.encryptedDataKey[0] === ENCRYPTED_DATA_KEY_OTHER_TAG) : null;
    const projection = projectTaskContent(context);
    const admitted = projectTaskForCaller(context, actor, projection);
    if (!admitted.ok) return admitted;
    const { ask, content, expectedVersion } = input.request;
    if (context.row.version !== expectedVersion) return { ok: false, error: 'task_version_conflict' };
    const recipient = ask && (ask.kind !== 'taken_back' || ask.wasTaken) ? await readTaskResourceInTx(tx, {
        ownerAccountId: input.ownerAccountId, taskId: input.taskId,
        actorAccountId: ask.accountId, authentication: backgroundDeliveryAuthentication(),
    }) : undefined;
    if (ask?.kind === 'asked' && (!recipient?.ok || !canEditTask(recipient.value.access))) {
        return { ok: false, error: 'task_share_required' };
    }
    if (ask?.kind === 'asked' && ask.reviewId !== undefined) {
        const refusal = await findTaskReviewHandoverRefusalInTx(tx, { actorAccountId: input.actorAccountId, authentication: input.authentication,
            reviewId: ask.reviewId, recipientAccountId: ask.accountId,
            task: { ownerAccountId: input.ownerAccountId, taskId: input.taskId } });
        if (refusal) return { ok: false, error: refusal };
    }
    const accountCiphertext = content.t === 'encrypted' && content.k === undefined ? content.c : null;
    if (accountCiphertext !== null && !areAccountScopedWritesAllowedForFence(tx, context.row.accountId, fence, [
        { kind: 'raw_kv', ciphertext: accountCiphertext },
    ])) {
        return { ok: false, error: 'task_encryption_mode_mismatch' };
    }
    const usesTaggedAccountCiphertext = accountCiphertext?.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX) === true;
    const previousContent = admitted.value.content;
    if (accountCiphertext !== null && !usesTaggedAccountCiphertext
        && previousContent.t === 'encrypted' && previousContent.k === undefined
        && previousContent.c.startsWith(ACCOUNT_SCOPED_BLOB_V2_PREFIX)) {
        return { ok: false, error: 'task_encryption_mode_mismatch' };
    }
    let nextValue: Uint8Array;
    try {
        // A legacy edit retains raw storage only when the existing row is also raw.
        nextValue = accountCiphertext !== null && !usesTaggedAccountCiphertext && projection?.legacyCiphertext
            ? privacyKit.decodeBase64(accountCiphertext)
            : new TextEncoder().encode(JSON.stringify(content));
    } catch {
        return { ok: false, error: 'task_invalid_content' };
    }
    const audience = resolveResourceGrantAudienceFromFacts(taskGrantFacts(context.row));
    const written = await writeTaskContentInTx(tx, context, expectedVersion, nextValue, audience, usesTaggedAccountCiphertext);
    if (!written.ok) return written;
    if (ask) {
        const askedAccountId = ask.kind === 'taken' || ask.kind === 'not_now' ? input.actorAccountId : ask.accountId;
        const openNoticeId = derivePrivateArtifactSourceIdV1(JSON.stringify(['task-ask', context.row.id, askedAccountId]), null);
        const noticeKind = deriveArtifactStoredKindV1({ kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1 });
        if (ask.kind === 'asked' && ask.replacesAccountId && ask.replacesAccountId !== askedAccountId) {
            const replacedNoticeId = derivePrivateArtifactSourceIdV1(JSON.stringify(['task-ask', context.row.id, ask.replacesAccountId]), null);
            await retireAccountNoticeInTx(tx, ask.replacesAccountId, replacedNoticeId, noticeKind);
        }
        await retireAccountNoticeInTx(tx, askedAccountId, openNoticeId, noticeKind);
        if (recipient?.ok) {
            const profile = input.actorAccountId === input.ownerAccountId ? context.row.account
                : await tx.account.findUnique({ where: { id: input.actorAccountId }, select: ACCOUNT_DISPLAY_PROFILE_SELECT });
            const actorName = profile ? resolveAccountDisplayLabelV1(projectAccountDisplayProfileV1(profile, false)) : null;
            // The notice owner may skip delivery for quota or key readiness. The Task answer still stands.
            await writeAccountNoticeInTx(tx, {
                accountId: ask.accountId, ...(ask.kind === 'asked' ? { artifactId: openNoticeId } : {}),
                title: 'task_ask', logModule: 'tasks', body: { v: 1, resolved: false,
                    type: ask.kind === 'asked' ? 'decision' : 'update',
                    source: { kind: 'host', topic: 'task_ask', event: ask.kind, actorAccountId: input.actorAccountId,
                        actorName, task: { ownerAccountId: input.ownerAccountId, taskId: input.taskId } } },
            });
        }
    }
    return { ok: true, value: { ...admitted.value, content, version: written.value } };
}

type TaskDeletionInput = TaskActorInput & Readonly<{ request: TaskResourceDeleteRequestV1; preserveDiscussion?: true }>;
type TaskDeletionResult = TaskResult<ReturnType<typeof TaskResourceDeleteResponseV1Schema.parse>>;

class TaskDeletionRefused extends Error {
    constructor(readonly code: TaskResourceErrorV1) {
        super(code);
    }
}

function admitTaskDeletion(input: TaskDeletionInput): TaskResult<readonly string[]> {
    if (input.actorAccountId !== input.ownerAccountId) return { ok: false, error: 'task_not_found' };
    const { changes } = input.request;
    const taskIds = [input.taskId, ...changes.map(change => change.taskId)];
    if (new Set(taskIds).size !== taskIds.length || changes.some(change => change.taskId === 'index')) {
        return { ok: false, error: 'task_invalid_content' };
    }
    return { ok: true, value: taskIds };
}

/** Apply the owner's sealed graph changes and retire the Task. The caller must roll back on refusal. */
export async function deleteTaskResourceInTx(tx: Tx, input: TaskDeletionInput): Promise<TaskDeletionResult> {
    const admitted = admitTaskDeletion(input);
    return admitted.ok ? applyTaskDeletionInTx(tx, input, admitted.value) : admitted;
}

async function applyTaskDeletionInTx(tx: Tx, input: TaskDeletionInput, taskIds: readonly string[]): Promise<TaskDeletionResult> {
    const { expectedVersion, changes } = input.request;
    const fence = await lockTaskMutationsInTx(tx, input.ownerAccountId, taskIds);
    if (!fence) return { ok: false, error: 'task_not_found' };
    const resolved = await resolveTaskContextInTx(tx, input, { includeFullAudience: true });
    if (!resolved.ok) return resolved;
    const context = resolved.value;
    if (context.row.version !== expectedVersion) return { ok: false, error: 'task_version_conflict' };
    if (input.preserveDiscussion && await tx.discussion.findUnique({
        where: { id: taskDiscussionId(context.row.id) }, select: { id: true },
    })) return { ok: false, error: 'task_has_discussion' };
    for (const { taskId, ...request } of changes) {
        const changed = await mutateLockedTaskResourceInTx(tx, { ...input, taskId, request }, fence);
        if (!changed.ok) return changed;
    }
    const audience = resolveResourceGrantAudienceFromFacts(taskGrantFacts(context.row));
    const written = await writeTaskContentInTx(tx, context, expectedVersion, null, audience);
    if (!written.ok) return written;
    await cleanupDeletedTaskResourceInTx(tx, {
        taskRowId: context.row.id,
        ownerAccountId: context.row.accountId,
        audienceAccountIds: audience,
    });
    return { ok: true, value: { deleted: true } };
}

/** Rewrite the graph and retire the Task, its anchored Discussion, grants and keys in one transaction. */
export async function deleteTaskResource(input: TaskDeletionInput): Promise<TaskDeletionResult> {
    const admitted = admitTaskDeletion(input);
    if (!admitted.ok) return admitted;
    try {
        return await inTx(async tx => {
            const result = await applyTaskDeletionInTx(tx, input, admitted.value);
            if (!result.ok) throw new TaskDeletionRefused(result.error);
            return result;
        });
    } catch (error) {
        if (error instanceof TaskDeletionRefused) return { ok: false, error: error.code };
        throw error;
    }
}

export const readTaskResource = (input: TaskActorInput) => inReadSnapshot(tx => readTaskResourceInTx(tx, input));
export const listTaskResources = (actorAccountId: string, selection?: TaskResourceSelectionV1, authentication?: SessionAccessAuthentication) =>
    inReadSnapshot(tx => listTaskResourcesInTx(tx, actorAccountId, selection, authentication));
export const mutateTaskResource = (input: Parameters<typeof mutateTaskResourceInTx>[1]) => inTx(tx => mutateTaskResourceInTx(tx, input));
