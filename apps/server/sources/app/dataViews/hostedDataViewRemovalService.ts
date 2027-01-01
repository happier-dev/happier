import type { z } from 'zod/mini';
import type { HostedDataViewRemoveResultV1Schema } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import { acquireArtifactPublicationLocksInTx, resolveArtifactAccessInTx } from '@/app/artifacts/artifactAccessService';
import { inTx, type Tx } from '@/storage/inTx';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { prismaRuntime } from '@/storage/prisma';
import { retireHostedDataViewAutomationsInTx } from '@/app/automations/automationCrudService';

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
    retireAutomations?: true;
}>): Promise<void> {
    const { accountId, viewArtifactId, retireAutomations } = input;
    const ids = await readHostedDataViewIdsForArtifact(tx, { accountId, viewArtifactId });
    if (ids.length === 0) return;
    for (const idChunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 6 })) {
        const viewIds = { in: [...idChunk] };
        if (retireAutomations) {
            await retireHostedDataViewAutomationsInTx(tx, accountId, viewIds.in);
        }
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
