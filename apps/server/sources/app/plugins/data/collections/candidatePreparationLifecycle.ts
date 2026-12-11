import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";

export async function readStagedCollectionPreparationPluginIdsTx(input: Readonly<{
    tx: Tx;
    accountId: string;
    pluginIds: readonly string[];
}>): Promise<Array<{ pluginId: string }>> {
    const uniquePluginIds = [...new Set(input.pluginIds)];
    if (uniquePluginIds.length === 0) return [];
    const results: Array<{ pluginId: string }> = [];
    for (const chunk of portableQueryChunks({ values: uniquePluginIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await input.tx.pluginCollectionCandidatePreparationStage.groupBy({
            by: ["pluginId"],
            where: { accountId: input.accountId, pluginId: { in: [...chunk] } },
        });
        results.push(...rows);
    }
    return results;
}

/**
 * The one physical retirement primitive for non-authoritative candidate
 * preparations. Callers supply only their canonical lifecycle scope; stages
 * never decide when they remain current themselves.
 */
export async function retirePluginCollectionCandidatePreparationStagesTx(input: Readonly<{
    tx: Tx;
    accountId: string;
    pluginId?: string;
    candidateIdentity?: string;
    sourceRowDbIds?: readonly string[];
}>): Promise<void> {
    const sourceRowDbIds = input.sourceRowDbIds
        ? [...new Set(input.sourceRowDbIds)]
        : undefined;
    if (sourceRowDbIds?.length === 0) return;
    const binding = {
        accountId: input.accountId,
        ...(input.pluginId ? { pluginId: input.pluginId } : {}),
        ...(input.candidateIdentity ? { candidateIdentity: input.candidateIdentity } : {}),
    };
    if (!sourceRowDbIds) {
        await input.tx.pluginCollectionCandidatePreparationStage.deleteMany({ where: binding });
        return;
    }
    const fixedBindings = Object.keys(binding).length;
    for (const chunk of portableQueryChunks({ values: sourceRowDbIds, bindingsPerValue: 1, fixedBindings })) {
        await input.tx.pluginCollectionCandidatePreparationStage.deleteMany({
            where: {
                ...binding,
                sourceRowDbId: { in: [...chunk] },
            },
        });
    }
}
