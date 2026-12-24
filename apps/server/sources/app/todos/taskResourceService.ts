import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import * as privacyKit from 'privacy-kit';
import type { TaskResourceAddressV1, TaskResourceContentV1, TaskResourceV1, TaskResourceErrorV1,
    TaskResourceMutateRequestV1, TaskResourcesListResponseV1, TaskResourceUnavailableV1, TaskResourceSelectionV1 } from '@happier-dev/protocol/actions/internalTaskActions';
import type { TaskResourceDeleteResponseV1Schema } from '@happier-dev/protocol/actions/internalTaskActions';
import { inTx, inReadSnapshot, type Tx } from '@/storage/inTx';
import { acquireUserKvRowLockInTx, applyUserKvMutationsInTx } from '@/app/kv/kvMutate';
import { assertAndClassifyAccountJsonKvStoredContentMatchesAccountMode, assertAccountJsonKvMutationStoredContent,
    AccountJsonKvStoredContentModeMismatchError,
    type AccountJsonKvStoredContentClassification } from '@/app/kv/accountJsonKvStoredContent';
import { acquireAccountEncryptionTransitionFenceInTx } from '@/app/encryption/accountEncryptionTransition';
import { deriveAccountRecipientEnvelopeReadinessFromRow, type AccountRecipientEnvelopeReadiness } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { RECIPIENT_READINESS_SELECT, type RecipientReadinessRow } from '@/app/session/encryption/sessionDataKeyRecipientProjection';
import { backgroundDeliveryAuthentication, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { mergeResourceGrantArmPages, resourceGrantPageAccessArms, projectResourceRecipientEnvelope,
    readResourceGrantPrincipalAudienceInTx, resolveResourceGrantAudienceFromFacts, type ResourceGrantAccess, type ResourceGrantAccessDecision, type ResourceRecipientEnvelopeUse } from '@/app/teams/resourceGrantAccess';
import type { Prisma } from '@prisma/client';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import { ACCOUNT_DISPLAY_PROFILE_SELECT, projectAccountDisplayProfileV1, resolveAccountDisplayLabelV1 } from '@/app/account/profile/accountDisplayProfile';
import { deleteTaskDiscussionInTx } from '@/app/discussions/deleteTaskDiscussionInTx';
import { taskAccessFactsSelect, taskCredentialFactsSelect, taskGrantFacts, resolveTaskGrantAdmissionsForRowsInTx, taskRowsWhere } from './taskGrantStorageAdapter';
import { publishTaskAudienceChangedInTx, publishTaskChangedInTx } from './taskChanges';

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
    projection = projectTaskContent(context), recipientEnvelopeUse: ResourceRecipientEnvelopeUse = 'current_only'): TaskResult<TaskResourceV1> {
    const { row, access } = context;
    const content = projection?.content;
    if (!content || !access.encryptionMode) return { ok: false, error: 'task_content_unavailable' };
    let encryptedDataKey: string | null = null;
    if (content.t === 'encrypted' && 'k' in content && content.k === 'task') {
        const envelope = row.keyEnvelopes[0];
        const key = actor && envelope ? projectResourceRecipientEnvelope(actor.account, envelope, actor.readiness, actor.currentRecipient, recipientEnvelopeUse) : null;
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
    return projectTaskForCaller(context, actor, undefined, 'ordinary_read');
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
        const result = projectTaskForCaller(context, actor, projection, 'ordinary_read');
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

export interface LockedTaskMutation {
    readonly rowId: string;
    readonly audience: readonly string[];
}

/** Lock the existing owner row under the Account conversion boundary, without a second CAS implementation. */
export async function lockTaskMutationDetailsInTx(
    tx: Tx,
    input: TaskActorInput,
    additionalPrincipal?: PrincipalRefV1,
): Promise<LockedTaskMutation | null> {
    if (input.taskId === 'index') return null;
    const row = await tx.userKVStore.findUnique({
        where: { accountId_key: { accountId: input.ownerAccountId, key: `todo.${input.taskId}` } },
        select: { ...taskAccessFactsSelect(), id: true, value: true },
    });
    if (!row) return null;
    const audience = row.value === null ? [] : resolveResourceGrantAudienceFromFacts(taskGrantFacts(row));
    const lockAudience = additionalPrincipal
        ? [...audience, ...await readResourceGrantPrincipalAudienceInTx(tx, {
            ownerAccountId: input.ownerAccountId, principal: additionalPrincipal,
        })]
        : audience;
    await acquireAccountChangePublicationLocksInTx(tx, [input.ownerAccountId, ...lockAudience], { includeSingleAccount: true });
    const mode = await acquireAccountEncryptionTransitionFenceInTx(tx, input.ownerAccountId, 'content');
    if (mode.status !== 'ready' || !await acquireUserKvRowLockInTx(tx, { accountId: input.ownerAccountId, key: `todo.${input.taskId}` })) {
        return null;
    }
    return { rowId: row.id, audience };
}

/** Lock the existing owner row under the Account conversion boundary, without a second CAS implementation. */
export async function lockTaskMutationInTx(tx: Tx, input: TaskActorInput, additionalPrincipal?: PrincipalRefV1): Promise<boolean> {
    return (await lockTaskMutationDetailsInTx(tx, input, additionalPrincipal)) !== null;
}

async function writeTaskContentInTx(
    tx: Tx,
    context: TaskContext,
    expectedVersion: number,
    nextValue: Uint8Array | null,
    knownAudience?: readonly string[],
): Promise<TaskResult<number>> {
    try {
        const applied = await applyUserKvMutationsInTx(tx, { uid: context.row.accountId }, [{ key: context.row.key,
            version: expectedVersion, value: nextValue === null ? null : privacyKit.encodeBase64(nextValue) }], (mutation, existing) => {
            assertAccountJsonKvMutationStoredContent({ key: mutation.key, persistedValue: existing?.value ?? null, nextValue,
                accountMode: context.access.encryptionMode, supportsCurrentProtocol: true, usage: 'task_resource' });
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

/** Authorization precedes the canonical KV CAS, so denied callers never learn the current value/version. */
export async function mutateTaskResourceInTx(tx: Tx, input: TaskActorInput & Readonly<{
    request: TaskResourceMutateRequestV1;
}>): Promise<TaskResult<TaskResourceV1>> {
    if (!await lockTaskMutationDetailsInTx(tx, input)) return { ok: false, error: 'task_not_found' };
    const resolved = await resolveTaskContextInTx(tx, input, { includeFullAudience: true });
    if (!resolved.ok) return resolved;
    const context = resolved.value;
    if (context.access.level === 'view') return { ok: false, error: 'task_not_found' };
    if (!context.access.encryptionMode) return { ok: false, error: 'task_encryption_mode_mismatch' };
    const actor = context.access.encryptionMode === 'e2ee'
        ? await readTaskCallerInTx(tx, input.actorAccountId,
            context.row.keyEnvelopes[0]?.encryptedDataKey[0] === ENCRYPTED_DATA_KEY_OTHER_TAG) : null;
    const projection = projectTaskContent(context);
    const admitted = projectTaskForCaller(context, actor, projection);
    if (!admitted.ok) return admitted;
    const content = input.request.content;
    let nextValue: Uint8Array;
    try {
        // Account ciphertext uses one wire envelope even when the row stores raw bytes.
        nextValue = projection?.legacyCiphertext && content.t === 'encrypted' && content.k === undefined
            ? privacyKit.decodeBase64(content.c)
            : new TextEncoder().encode(JSON.stringify(content));
    } catch {
        return { ok: false, error: 'task_invalid_content' };
    }
    const audience = resolveResourceGrantAudienceFromFacts(taskGrantFacts(context.row));
    const written = await writeTaskContentInTx(tx, context, input.request.expectedVersion, nextValue, audience);
    if (!written.ok) return written;
    return { ok: true, value: { ...admitted.value, content, version: written.value } };
}

/** Tombstone the owned Task and publish to its previous audience before retiring its anchored Discussion, grants, and keys. */
export async function deleteTaskResource(input: TaskActorInput): Promise<TaskResult<ReturnType<typeof TaskResourceDeleteResponseV1Schema.parse>>> {
    if (input.actorAccountId !== input.ownerAccountId) return { ok: false, error: 'task_not_found' };
    return inTx<TaskResult<ReturnType<typeof TaskResourceDeleteResponseV1Schema.parse>>>(async tx => {
        if (!await lockTaskMutationDetailsInTx(tx, input)) return { ok: false, error: 'task_not_found' };
        const resolved = await resolveTaskContextInTx(tx, input, { includeFullAudience: true });
        if (!resolved.ok) return resolved;
        const context = resolved.value;
        const audience = resolveResourceGrantAudienceFromFacts(taskGrantFacts(context.row));
        const written = await writeTaskContentInTx(tx, context, context.row.version, null, audience);
        if (!written.ok) return written;
        await deleteTaskDiscussionInTx(tx, {
            taskRowId: context.row.id,
            ownerAccountId: context.row.accountId,
            audienceAccountIds: audience,
        });
        await tx.taskGrant.deleteMany({ where: { taskId: context.row.id } });
        await tx.taskKeyEnvelope.deleteMany({ where: { taskId: context.row.id } });
        return { ok: true, value: { deleted: true } };
    });
}

export const readTaskResource = (input: TaskActorInput) => inReadSnapshot(tx => readTaskResourceInTx(tx, input));
export const listTaskResources = (actorAccountId: string, selection?: TaskResourceSelectionV1, authentication?: SessionAccessAuthentication) =>
    inReadSnapshot(tx => listTaskResourcesInTx(tx, actorAccountId, selection, authentication));
export const mutateTaskResource = (input: Parameters<typeof mutateTaskResourceInTx>[1]) => inTx(tx => mutateTaskResourceInTx(tx, input));
