import type { z } from 'zod/mini';
import type { HostedDataViewRemoveResultV1Schema } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import { acquireArtifactPublicationLocksInTx, resolveArtifactAccessInTx } from '@/app/artifacts/artifactAccessService';
import { inTx, type Tx } from '@/storage/inTx';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';
import { workflowRunSqlIdentifier } from '@/app/workflows/workflowRunAttention';

export async function readHostedDataViewIdsForArtifact(tx: Pick<Tx, 'dataView'>, input: Readonly<{
    viewArtifactId: string;
    accountId: string;
}>) {
    const views = await tx.dataView.findMany({ where: input, select: { id: true } });
    return views.map(view => view.id);
}

/** Erase the hosted source, its sealed delivery arms, and retained projections under the Artifact publication lock. */
export async function removeHostedDataViewsForArtifactInTx(tx: Tx, input: Readonly<{
    viewArtifactId: string;
    accountId: string;
}>): Promise<void> {
    const { accountId } = input;
    const ids = await readHostedDataViewIdsForArtifact(tx, input);
    if (ids.length === 0) return;
    for (const idChunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 6 })) {
        const viewIds = { in: [...idChunk] };
        await tx.dataView.deleteMany({ where: { accountId, id: viewIds } });
        await tx.automation.updateMany({
            where: { accountId, cloudJobKind: 'data_view_run', cloudDataViewId: viewIds,
                armedWorkflowGrant: jsonPathEquals(['issuerMode'], 'hosted_escrow') },
            data: { armedWorkflowGrant: prismaRuntime.DbNull },
        });
        await tx.automationRun.updateMany({
            where: { accountId, cloudDataViewId: viewIds,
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
