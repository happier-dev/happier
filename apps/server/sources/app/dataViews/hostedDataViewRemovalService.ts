import type { z } from 'zod/mini';
import type { HostedDataViewRemoveResultV1Schema } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import { acquireArtifactPublicationLocksInTx, resolveArtifactAccessInTx } from '@/app/artifacts/artifactAccessService';
import { inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';
import { workflowRunSqlIdentifier } from '@/app/workflows/workflowRunAttention';

/** Erase the hosted source and its retained projections under the Artifact publication lock. */
export async function removeHostedDataViewsForArtifactInTx(tx: Tx, input: Readonly<{
    viewArtifactId: string;
    accountId: string;
}>): Promise<void> {
    const views = await tx.dataView.findMany({ where: input, select: { id: true } });
    if (views.length === 0) return;
    const ids = views.map(view => view.id);
    for (const idChunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 4 })) {
        await tx.dataView.deleteMany({ where: { accountId: input.accountId, id: { in: [...idChunk] } } });
        await tx.automationRun.updateMany({
            where: { accountId: input.accountId, cloudDataViewId: { in: [...idChunk] },
                dataViewResultCiphertext: { not: null } },
            data: { dataViewResultCiphertext: null, dataViewResultRowCount: null },
        });
    }
}

/** Lock the consented copy while settling a projection so withdrawal either erases it or wins first. */
export async function retainHostedDataViewResultInTx(tx: Tx, input: Readonly<{
    id: string;
    accountId: string;
    revision: number;
    runStartedAt: Date;
}>): Promise<boolean> {
    const { id, accountId, revision, runStartedAt } = input;
    const provider = getDbProviderFromEnv(process.env, 'postgres');
    if (provider === 'sqlite') {
        return await tx.dataView.findFirst({ where: { id, accountId, revision,
            consentedAt: { lte: runStartedAt } }, select: { id: true } }) !== null;
    }
    const column = workflowRunSqlIdentifier;
    const rows = await tx.$queryRaw<readonly { id: string }[]>(prismaRuntime.sql`
        SELECT ${column('id')} FROM ${column('DataView')}
        WHERE ${column('id')} = ${id} AND ${column('accountId')} = ${accountId}
            AND ${column('revision')} = ${revision} AND ${column('consentedAt')} <= ${runStartedAt}
        FOR UPDATE`);
    return rows.length !== 0;
}

/** Withdraw hosted placement for an owned saved view, idempotently. */
export async function removeHostedDataView(input: Readonly<{
    viewArtifactId: string;
    requesterAccountId: string;
}>): Promise<z.output<typeof HostedDataViewRemoveResultV1Schema>> {
    return inTx(async tx => {
        await acquireArtifactPublicationLocksInTx(tx, input.viewArtifactId, [input.requesterAccountId]);
        const access = await resolveArtifactAccessInTx(tx, {
            artifactId: input.viewArtifactId, actorAccountId: input.requesterAccountId,
        });
        if (access?.level !== 'owner' || access.ownerAccountId !== input.requesterAccountId) {
            return { ok: false, code: 'data_view_not_found' };
        }
        await removeHostedDataViewsForArtifactInTx(tx, { viewArtifactId: input.viewArtifactId, accountId: access.ownerAccountId });
        return { ok: true };
    });
}
