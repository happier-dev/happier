import { ACCOUNT_JSON_KV_PREFIXES } from '@happier-dev/protocol/account/accountJsonKv';
import type { TaskResourceAddressV1, TaskResourceErrorV1 } from '@happier-dev/protocol/actions/internalTaskActions';
import { buildTaskAddressKeyV1, type TaskPlanBatchRequestV1 } from '@happier-dev/protocol/todos/taskResourceV1';
import * as privacyKit from 'privacy-kit';

import { acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import { AccountJsonKvStoredContentModeMismatchError } from '@/app/kv/accountJsonKvStoredContent';
import { kvMutateInTx, readUserKvMutationConflict, type KVMutation } from '@/app/kv/kvMutate';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { inTx } from '@/storage/inTx';

import { readTaskKvMutationAudienceInTx } from './taskChanges';
import { deleteTaskResourceInTx, lockTaskMutationInTx, mutateTaskResourceInTx, resolveTaskContextInTx } from './taskResourceService';

const indexKey = 'todo.index';
const taskKey = (taskId: string) => ACCOUNT_JSON_KV_PREFIXES.todo + taskId;

type Revision = Readonly<{ ownerAccountId?: string; taskId: string; expectedVersion: number }>;
type PlanBatchResult = Readonly<{ success: true; results: readonly { key: string; ownerAccountId?: string; version: number }[] }>
    | Readonly<{ error: TaskResourceErrorV1; key?: string }>;

class RefusedPlanMutation extends Error {
    constructor(readonly taskError: TaskResourceErrorV1, readonly key: string) {
        super('Task plan batch mutation refused');
    }
}

export async function mutateTaskPlanBatch(
    actorAccountId: string,
    authentication: SessionAccessAuthentication,
    input: TaskPlanBatchRequestV1,
): Promise<PlanBatchResult> {
    const address = (revision: Revision): TaskResourceAddressV1 => ({
        ownerAccountId: revision.ownerAccountId ?? actorAccountId, taskId: revision.taskId,
    });
    const writes = input.writes.map(write => ({ ...write, ...address(write), kind: 'edit' as const }));
    const removes = input.removals.map(removal => ({ ...removal, ...address(removal), kind: 'remove' as const }));
    const checks = (input.checks ?? []).map(check => ({ ...check, ownerAccountId: actorAccountId, kind: 'check' as const }));
    const revisions = [...writes, ...removes, ...checks];
    const graphChanges = removes.flatMap(({ ownerAccountId, changes }) =>
        changes.map(({ taskId }) => ({ ownerAccountId, taskId })));
    const affectedTasks = [...revisions, ...graphChanges];
    if (new Set(affectedTasks.map(buildTaskAddressKeyV1)).size !== affectedTasks.length) return { error: 'task_invalid_content' };

    // Creators and the private index keep Account KV's admission, revision, and delivery.
    const creates = writes.filter(write => write.expectedVersion === -1);
    const foreignCreate = creates.find(write => write.ownerAccountId !== actorAccountId);
    if (foreignCreate) return { error: 'task_not_found', key: taskKey(foreignCreate.taskId) };
    const raw: KVMutation[] = creates.map(write => ({
        key: taskKey(write.taskId), version: write.expectedVersion,
        value: privacyKit.encodeBase64(new TextEncoder().encode(JSON.stringify(write.content))),
    }));
    raw.push({ key: indexKey, version: input.index.expectedVersion, value: input.index.value });

    const existing = revisions.filter(revision => revision.expectedVersion !== -1);
    const keysByOwner = new Map<string, string[]>();
    for (const { ownerAccountId, taskId } of [...existing, ...graphChanges]) {
        const keys = keysByOwner.get(ownerAccountId) ?? [];
        keys.push(taskKey(taskId));
        keysByOwner.set(ownerAccountId, keys);
    }

    try {
        return await inTx(async tx => {
            // Declare the complete cohort before the first row lock, including previous recipients of removals.
            const audience = [actorAccountId];
            for (const [ownerAccountId, keys] of keysByOwner) {
                audience.push(ownerAccountId, ...await readTaskKvMutationAudienceInTx(tx, ownerAccountId, keys));
            }
            await acquireAccountChangePublicationLocksInTx(tx, audience, { includeSingleAccount: true });

            const versions = new Map<string, number>();
            const kv = await kvMutateInTx(tx, { uid: actorAccountId }, raw, { supportsCurrentProtocol: true },
                existing.map(revision => {
                    const { ownerAccountId, taskId } = revision;
                    const key = taskKey(taskId);
                    return {
                        accountId: ownerAccountId, key,
                        async write() {
                            const actor = { ownerAccountId, actorAccountId, authentication, taskId };
                            if (revision.kind === 'edit') {
                                const written = await mutateTaskResourceInTx(tx, { ...actor, request: revision });
                                if (!written.ok) throw new RefusedPlanMutation(written.error, key);
                                versions.set(buildTaskAddressKeyV1(revision), written.value.version);
                            } else if (revision.kind === 'remove') {
                                const removed = await deleteTaskResourceInTx(tx, {
                                    ...actor, request: { expectedVersion: revision.expectedVersion, changes: revision.changes },
                                    preserveDiscussion: revision.preserveDiscussion,
                                });
                                if (!removed.ok) throw new RefusedPlanMutation(removed.error, key);
                                versions.set(buildTaskAddressKeyV1(revision), revision.expectedVersion + 1);
                            } else {
                                if (!await lockTaskMutationInTx(tx, actor)) throw new RefusedPlanMutation('task_not_found', key);
                                const current = await resolveTaskContextInTx(tx, actor);
                                if (!current.ok) throw new RefusedPlanMutation(current.error, key);
                                if (current.value.row.version !== revision.expectedVersion) throw new RefusedPlanMutation('task_version_conflict', key);
                            }
                        },
                    };
                }));
            if (!kv.success) throw new RefusedPlanMutation('task_version_conflict', kv.errors![0]!.key);
            const rawVersions = new Map(kv.results!.map(row => [row.key, row.version]));
            const result = (revision: typeof revisions[number]) => {
                const key = taskKey(revision.taskId);
                const { ownerAccountId } = revision;
                return {
                    key, ...(ownerAccountId !== actorAccountId ? { ownerAccountId } : {}),
                    version: revision.expectedVersion === -1 ? rawVersions.get(key)! : versions.get(buildTaskAddressKeyV1(revision))!,
                };
            };
            return {
                success: true,
                results: [...writes.map(result), { key: indexKey, version: rawVersions.get(indexKey)! }, ...removes.map(result)],
            };
        });
    } catch (error) {
        // Throwing through inTx discards earlier writes and pending publications on a later refusal.
        if (error instanceof RefusedPlanMutation) return { error: error.taskError, key: error.key };
        if (error instanceof AccountJsonKvStoredContentModeMismatchError) return { error: 'task_encryption_mode_mismatch' };
        const conflict = await readUserKvMutationConflict(error);
        if (conflict) return { error: 'task_version_conflict', key: conflict.key };
        throw error;
    }
}
