import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

/** A stored Saved Secret selection is current only for its exact owner and revision. */
export async function areSavedSecretRevisionsCurrentInTx(
    tx: Tx,
    ownerAccountId: string,
    selected: readonly Readonly<{ resourceId: string; resourceRevision: number }>[],
): Promise<boolean> {
    const revisions = new Map<string, number>();
    const resourceIds = [...new Set(selected.map(resource => resource.resourceId))];
    for (const chunk of portableQueryChunks({ values: resourceIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const resources = await tx.savedSecretResource.findMany({
            where: { ownerAccountId, id: { in: [...chunk] } },
            select: { id: true, revision: true },
        });
        for (const resource of resources) revisions.set(resource.id, resource.revision);
    }
    return selected.every(resource => revisions.get(resource.resourceId) === resource.resourceRevision);
}
