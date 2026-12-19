import type {
    PluginCollectionHostReferenceAdapter,
    PluginCollectionHostReferenceResolution,
} from "@/app/plugins/data/collections/hostReferences";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";

import { artifactOrdinaryWhere } from "./artifactClassification";

const AVAILABLE = Object.freeze({ status: "available" as const });
const TOMBSTONE = Object.freeze({ status: "tombstone" as const });
const UNAVAILABLE = Object.freeze({ status: "unavailable" as const });

/**
 * Set-oriented companion to `artifactPluginCollectionHostReferenceAdapter.resolveInTx`.
 * Resolves all distinct Artifact references for one Account in O(1) chunked queries
 * (skipping the tombstone change lookup entirely when every target is live).
 */
export async function resolveArtifactHostReferencesInTx(input: Readonly<{
    tx: Tx;
    accountId: string;
    targetIds: readonly string[];
}>): Promise<ReadonlyMap<string, PluginCollectionHostReferenceResolution>> {
    const uniqueIds = [...new Set(input.targetIds)];
    const results = new Map<string, PluginCollectionHostReferenceResolution>();
    if (uniqueIds.length === 0) return results;

    const liveIds = new Set<string>();
    for (const chunk of portableQueryChunks({ values: uniqueIds, bindingsPerValue: 1, fixedBindings: 6 })) {
        const artifacts = await input.tx.artifact.findMany({
            where: {
                id: { in: [...chunk] },
                accountId: input.accountId,
                ...artifactOrdinaryWhere,
            },
            select: { id: true },
        });
        for (const artifact of artifacts) liveIds.add(artifact.id);
    }

    const missingIds: string[] = [];
    for (const id of uniqueIds) {
        if (liveIds.has(id)) {
            results.set(id, AVAILABLE);
        } else {
            missingIds.push(id);
        }
    }

    if (missingIds.length > 0) {
        const tombstoneIds = new Set<string>();
        for (const chunk of portableQueryChunks({ values: missingIds, bindingsPerValue: 1, fixedBindings: 3 })) {
            const changes = await input.tx.accountChange.findMany({
                where: {
                    accountId: input.accountId,
                    kind: "artifact",
                    entityId: { in: [...chunk] },
                },
                select: { entityId: true, artifactId: true },
            });
            for (const change of changes) {
                if (change.artifactId === null) tombstoneIds.add(change.entityId);
            }
        }
        for (const id of missingIds) {
            results.set(id, tombstoneIds.has(id) ? TOMBSTONE : UNAVAILABLE);
        }
    }

    return results;
}

/**
 * Canonical Account-authorized Artifact reference admission for plugin data.
 *
 * A live Artifact is available. After its owning Account deletes it, the
 * incumbent Artifact change record remains as the deletion tombstone until its
 * own retention lifecycle removes it. Data never reads either Artifact table
 * directly and cannot turn a relation target into an Artifact capability.
 */
export const artifactPluginCollectionHostReferenceAdapter = {
    hostKind: "artifact",
    async resolveInTx({ tx, accountId, targetId }) {
        const artifact = await tx.artifact.findFirst({
            where: {
                id: targetId,
                accountId,
                ...artifactOrdinaryWhere,
            },
            select: { id: true },
        });
        if (artifact) return AVAILABLE;

        const change = await tx.accountChange.findUnique({
            where: {
                accountId_kind_entityId: {
                    accountId,
                    kind: "artifact",
                    entityId: targetId,
                },
            },
            select: { artifactId: true },
        });
        return change?.artifactId === null ? TOMBSTONE : UNAVAILABLE;
    },
} satisfies PluginCollectionHostReferenceAdapter;
