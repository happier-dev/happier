import { buildTaskResourceChangeEntityIdV1 } from '@happier-dev/protocol/actions/internalTaskActions';
import { resolveDiscussionAudienceInTx } from '@/app/discussions/access';
import { markDiscussionAudiencesChangedInTx } from '@/app/discussions/changes';
import { taskDiscussionId } from '@/app/discussions/taskDiscussionIdentity';
import { deleteTaskDiscussionInTx } from '@/app/discussions/deleteTaskDiscussionInTx';
import type { Tx } from '@/storage/inTx';
import { markAccountsChanged } from '@/app/changes/markAccountChanged';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { resolveResourceGrantAudienceFromFacts } from '@/app/teams/resourceGrantAccess';
import { taskAccessFactsSelect, taskGrantFacts, taskRowsWhere, type TaskAccessFacts } from './taskGrantStorageAdapter';

type TaskPublicationRow = TaskAccessFacts & Readonly<{ id: string; key: string }>;

export function isTaskResourceKvKey(key: string): boolean {
    return key.startsWith(taskRowsWhere.key.startsWith) && key !== taskRowsWhere.key.not;
}

/** Retire a tombstoned Task's grant, key and Discussion state in its write transaction. */
export async function cleanupDeletedTaskResourceInTx(
    tx: Tx,
    input: Readonly<{ taskRowId: string; ownerAccountId: string; audienceAccountIds: readonly string[] }>,
): Promise<void> {
    await deleteTaskDiscussionInTx(tx, input);
    await tx.taskGrant.deleteMany({ where: { taskId: input.taskRowId } });
    await tx.taskKeyEnvelope.deleteMany({ where: { taskId: input.taskRowId } });
}

/** Publish only the qualified identity to an already-known audience, without re-reading the task row. */
export async function publishTaskAudienceChangedInTx(
    tx: Tx,
    input: Readonly<{ ownerAccountId: string; taskId: string; audience: readonly string[] }>,
    additionalAccountIds: readonly string[] = [],
): Promise<void> {
    await markAccountsChanged(tx, {
        kind: 'kv',
        accountIds: [...new Set([...input.audience, ...additionalAccountIds])],
        entityId: buildTaskResourceChangeEntityIdV1({ ownerAccountId: input.ownerAccountId, taskId: input.taskId }),
    });
}

async function publishTaskRowChangedInTx(tx: Tx, row: TaskPublicationRow, additionalAccountIds: readonly string[] = []): Promise<void> {
    await publishTaskAudienceChangedInTx(tx, {
        ownerAccountId: row.accountId,
        taskId: row.key.slice('todo.'.length),
        audience: resolveResourceGrantAudienceFromFacts(taskGrantFacts(row)),
    }, additionalAccountIds);
}

/** Publish only the qualified identity to current and just-revoked recipients, never task content. */
export async function publishTaskChangedInTx(tx: Tx, resourceId: string, additionalAccountIds: readonly string[] = []): Promise<void> {
    const row = await tx.userKVStore.findUnique({ where: { id: resourceId }, select: { ...taskAccessFactsSelect(), id: true, key: true } });
    if (!row) return;
    await publishTaskRowChangedInTx(tx, row, additionalAccountIds);
}

/** Refresh an existing Task Discussion for its current readers after a grant changes. */
export async function publishTaskDiscussionGrantChangedInTx(tx: Tx, taskRowId: string): Promise<void> {
    const discussionId = taskDiscussionId(taskRowId);
    const audience = await resolveDiscussionAudienceInTx(tx, discussionId);
    if (audience.length === 0) return;
    await markDiscussionAudiencesChangedInTx(tx, new Map([[discussionId, audience]]), true);
}

/** Read touched shared Tasks and newly tombstoned Tasks, which can still anchor a private Discussion. */
async function readTaskKvMutationPublicationRowsInTx(
    tx: Tx, ownerAccountId: string, keys: readonly string[], deletedKeys?: ReadonlySet<string>,
): Promise<TaskPublicationRow[]> {
    const taskKeys = [...new Set(keys.filter(isTaskResourceKvKey))];
    const rows: TaskPublicationRow[] = [];
    for (const chunk of portableQueryChunks({ values: taskKeys, bindingsPerValue: deletedKeys?.size ? 2 : 1, fixedBindings: 2 })) {
        const deleted = chunk.filter(key => deletedKeys?.has(key));
        rows.push(...await tx.userKVStore.findMany({ where: { accountId: ownerAccountId, key: { in: [...chunk] },
            ...(deleted.length === 0 ? { grants: { some: {} } } : {
                OR: [{ grants: { some: {} } }, { key: { in: deleted } }],
            }) },
            select: { ...taskAccessFactsSelect(), id: true, key: true } }));
    }
    return rows;
}

/** The first Account admission includes the whole prospective publication cohort. */
export async function readTaskKvMutationAudienceInTx(tx: Tx, ownerAccountId: string, keys: readonly string[]): Promise<string[]> {
    const rows = await readTaskKvMutationPublicationRowsInTx(tx, ownerAccountId, keys);
    return [...new Set(rows.flatMap(row => resolveResourceGrantAudienceFromFacts(taskGrantFacts(row))))];
}

/** Raw task writes share the task publisher and tombstone cleanup; only the owner receives the KV body. */
export async function publishTaskKvMutationChangesInTx(
    tx: Tx, ownerAccountId: string, keys: readonly string[], deletedKeys: ReadonlySet<string>,
): Promise<void> {
    for (const row of await readTaskKvMutationPublicationRowsInTx(tx, ownerAccountId, keys, deletedKeys)) {
        if (row.grants.length > 0) await publishTaskRowChangedInTx(tx, row);
        if (deletedKeys.has(row.key)) {
            await cleanupDeletedTaskResourceInTx(tx, {
                taskRowId: row.id,
                ownerAccountId,
                audienceAccountIds: resolveResourceGrantAudienceFromFacts(taskGrantFacts(row)),
            });
        }
    }
}
