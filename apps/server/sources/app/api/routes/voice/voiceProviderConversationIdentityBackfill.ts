import { inTx } from "@/storage/inTx";
import { db } from "@/storage/db";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import {
    VoiceProviderConversationIdentityCollisionError,
    assertVoiceProviderConversationIdentityExactMatch,
    createVoiceProviderConversationIdentity,
} from "./voiceProviderConversationIdentity";

export type VoiceProviderConversationIdentityBackfillBatchResult = Readonly<{
    conversationsUpdated: number;
    leasesUpdated: number;
    hasMore: boolean;
}>;

export type VoiceProviderConversationIdentityBackfillRemaining = Readonly<{
    conversations: number;
    leases: number;
}>;

export async function countVoiceProviderConversationIdentityBackfillRemaining(): Promise<VoiceProviderConversationIdentityBackfillRemaining> {
    const [conversations, leases] = await Promise.all([
        db.voiceConversation.count({
            where: { providerConversationKey: null },
        }),
        db.voiceSessionLease.count({
            where: {
                providerConversationKey: null,
                providerId: { not: null },
                providerConversationId: { not: null },
            },
        }),
    ]);
    return { conversations, leases };
}

/**
 * Backfills one bounded batch for rolling deployments whose migration added
 * nullable digest columns. Re-run until both counters are zero before the
 * follow-up NOT NULL/legacy-index removal migration is deployed.
 */
export async function backfillVoiceProviderConversationIdentityBatch(params: Readonly<{
    batchSize: number;
}>): Promise<VoiceProviderConversationIdentityBackfillBatchResult> {
    const batchSize = Math.max(1, Math.min(1_000, Math.floor(params.batchSize)));
    return inTx(async (tx) => {
        const [conversations, leases] = await Promise.all([
            tx.voiceConversation.findMany({
                where: { providerConversationKey: null },
                orderBy: { id: "asc" },
                take: batchSize,
                select: {
                    id: true,
                    providerId: true,
                    providerConversationId: true,
                },
            }),
            tx.voiceSessionLease.findMany({
                where: {
                    providerConversationKey: null,
                    providerId: { not: null },
                    providerConversationId: { not: null },
                },
                orderBy: { id: "asc" },
                take: batchSize,
                select: {
                    id: true,
                    accountId: true,
                    providerId: true,
                    providerConversationId: true,
                },
            }),
        ]);

        const conversationUpdates = conversations.map((row) => ({
            row,
            identity: createVoiceProviderConversationIdentity({
                providerId: row.providerId,
                providerConversationId: row.providerConversationId,
            }),
        }));
        const leaseUpdates = leases.flatMap((row) => {
            if (row.providerId === null || row.providerConversationId === null) return [];
            return [{
                row,
                identity: createVoiceProviderConversationIdentity({
                    providerId: row.providerId,
                    providerConversationId: row.providerConversationId,
                }),
            }];
        });

        // Collision/duplicate reads precede the first mutation, so a rejected batch
        // leaves every row unchanged.
        const seenConversationByKey = new Map<string, (typeof conversationUpdates)[number]>();
        const conversationKeysByProvider = new Map<string, Set<string>>();
        for (const entry of conversationUpdates) {
            const key = JSON.stringify([entry.identity.providerId, entry.identity.providerConversationKey]);
            const prior = seenConversationByKey.get(key);
            if (prior) {
                assertVoiceProviderConversationIdentityExactMatch({
                    expected: entry.identity,
                    stored: prior.identity,
                });
                if (prior.row.id !== entry.row.id) {
                    throw new VoiceProviderConversationIdentityCollisionError();
                }
            } else {
                seenConversationByKey.set(key, entry);
            }
            let keys = conversationKeysByProvider.get(entry.identity.providerId);
            if (!keys) {
                keys = new Set<string>();
                conversationKeysByProvider.set(entry.identity.providerId, keys);
            }
            keys.add(entry.identity.providerConversationKey);
        }

        const existingConversationsByKey = new Map<string, Readonly<{
            id: string;
            providerId: string;
            providerConversationId: string;
            providerConversationKey: string | null;
        }>>();
        for (const [providerId, keys] of conversationKeysByProvider) {
            for (const keyChunk of portableQueryChunks({ values: [...keys], bindingsPerValue: 1, fixedBindings: 1 })) {
                const rows = await tx.voiceConversation.findMany({
                    where: {
                        providerId,
                        providerConversationKey: { in: [...keyChunk] },
                    },
                    select: {
                        id: true,
                        providerId: true,
                        providerConversationId: true,
                        providerConversationKey: true,
                    },
                });
                for (const existing of rows) {
                    if (existing.providerConversationKey === null) continue;
                    existingConversationsByKey.set(
                        JSON.stringify([existing.providerId, existing.providerConversationKey]),
                        existing,
                    );
                }
            }
        }

        for (const entry of conversationUpdates) {
            const existing = existingConversationsByKey.get(
                JSON.stringify([entry.identity.providerId, entry.identity.providerConversationKey]),
            );
            if (!existing) continue;
            assertVoiceProviderConversationIdentityExactMatch({
                expected: entry.identity,
                stored: {
                    providerId: existing.providerId,
                    providerConversationId: existing.providerConversationId,
                    providerConversationKey: existing.providerConversationKey ?? "",
                },
            });
            if (existing.id !== entry.row.id) {
                throw new VoiceProviderConversationIdentityCollisionError();
            }
        }

        const seenLeaseByKey = new Map<string, (typeof leaseUpdates)[number]>();
        const leasePairsByProvider = new Map<string, Map<string, Readonly<{ accountId: string; providerConversationKey: string }>>>();
        for (const entry of leaseUpdates) {
            const key = JSON.stringify([entry.row.accountId, entry.identity.providerId, entry.identity.providerConversationKey]);
            const prior = seenLeaseByKey.get(key);
            if (prior) {
                assertVoiceProviderConversationIdentityExactMatch({
                    expected: entry.identity,
                    stored: prior.identity,
                });
            } else {
                seenLeaseByKey.set(key, entry);
            }
            let pairs = leasePairsByProvider.get(entry.identity.providerId);
            if (!pairs) {
                pairs = new Map();
                leasePairsByProvider.set(entry.identity.providerId, pairs);
            }
            if (!pairs.has(key)) {
                pairs.set(key, {
                    accountId: entry.row.accountId,
                    providerConversationKey: entry.identity.providerConversationKey,
                });
            }
        }

        const existingLeasesByKey = new Map<string, Array<Readonly<{
            accountId: string;
            providerId: string | null;
            providerConversationId: string | null;
            providerConversationKey: string | null;
        }>>>();
        for (const [providerId, pairs] of leasePairsByProvider) {
            for (const pairChunk of portableQueryChunks({ values: [...pairs.values()], bindingsPerValue: 2, fixedBindings: 1 })) {
                const accountIds = [...new Set(pairChunk.map((pair) => pair.accountId))];
                const keys = [...new Set(pairChunk.map((pair) => pair.providerConversationKey))];
                const rows = await tx.voiceSessionLease.findMany({
                    where: {
                        accountId: { in: accountIds },
                        providerId,
                        providerConversationKey: { in: keys },
                    },
                    select: {
                        accountId: true,
                        providerId: true,
                        providerConversationId: true,
                        providerConversationKey: true,
                    },
                });
                for (const existing of rows) {
                    if (existing.providerId === null || existing.providerConversationKey === null) continue;
                    const key = JSON.stringify([existing.accountId, existing.providerId, existing.providerConversationKey]);
                    const bucket = existingLeasesByKey.get(key);
                    if (bucket) bucket.push(existing);
                    else existingLeasesByKey.set(key, [existing]);
                }
            }
        }

        for (const entry of leaseUpdates) {
            const existingKeyRows = existingLeasesByKey.get(
                JSON.stringify([entry.row.accountId, entry.identity.providerId, entry.identity.providerConversationKey]),
            ) ?? [];
            for (const existing of existingKeyRows) {
                if (existing.providerId === null || existing.providerConversationId === null) {
                    throw new VoiceProviderConversationIdentityCollisionError();
                }
                assertVoiceProviderConversationIdentityExactMatch({
                    expected: entry.identity,
                    stored: {
                        providerId: existing.providerId,
                        providerConversationId: existing.providerConversationId,
                        providerConversationKey: existing.providerConversationKey ?? "",
                    },
                });
            }
        }

        let conversationsUpdated = 0;
        for (const entry of conversationUpdates) {
            const update = await tx.voiceConversation.updateMany({
                where: {
                    id: entry.row.id,
                    providerConversationKey: null,
                    providerId: entry.identity.providerId,
                    providerConversationId: entry.identity.providerConversationId,
                },
                data: { providerConversationKey: entry.identity.providerConversationKey },
            });
            conversationsUpdated += update.count;
        }

        let leasesUpdated = 0;
        const leaseUpdateGroups = new Map<string, Readonly<{
            providerId: string;
            providerConversationId: string;
            providerConversationKey: string;
            ids: string[];
        }>>();
        for (const entry of leaseUpdates) {
            const groupKey = JSON.stringify([
                entry.identity.providerId,
                entry.identity.providerConversationId,
                entry.identity.providerConversationKey,
            ]);
            const group = leaseUpdateGroups.get(groupKey);
            if (group) {
                group.ids.push(entry.row.id);
            } else {
                leaseUpdateGroups.set(groupKey, {
                    providerId: entry.identity.providerId,
                    providerConversationId: entry.identity.providerConversationId,
                    providerConversationKey: entry.identity.providerConversationKey,
                    ids: [entry.row.id],
                });
            }
        }
        for (const group of leaseUpdateGroups.values()) {
            for (const idChunk of portableQueryChunks({ values: group.ids, bindingsPerValue: 1, fixedBindings: 3 })) {
                const update = await tx.voiceSessionLease.updateMany({
                    where: {
                        id: idChunk.length === 1 ? idChunk[0]! : { in: [...idChunk] },
                        providerConversationKey: null,
                        providerId: group.providerId,
                        providerConversationId: group.providerConversationId,
                    },
                    data: { providerConversationKey: group.providerConversationKey },
                });
                leasesUpdated += update.count;
            }
        }

        return { conversationsUpdated, leasesUpdated, hasMore: conversations.length === batchSize || leases.length === batchSize };
    });
}
