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
    hasMore: boolean;
}>;

export type VoiceProviderConversationIdentityBackfillRemaining = Readonly<{
    conversations: number;
}>;

export async function countVoiceProviderConversationIdentityBackfillRemaining(): Promise<VoiceProviderConversationIdentityBackfillRemaining> {
    return { conversations: await db.voiceConversation.count({ where: { providerConversationKey: null } }) };
}

/**
 * Backfills one bounded batch for rolling deployments whose migration added
 * nullable digest columns. Re-run until the counter is zero before the
 * follow-up NOT NULL/legacy-index removal migration is deployed.
 */
export async function backfillVoiceProviderConversationIdentityBatch(params: Readonly<{
    batchSize: number;
}>): Promise<VoiceProviderConversationIdentityBackfillBatchResult> {
    const batchSize = Math.max(1, Math.min(1_000, Math.floor(params.batchSize)));
    return inTx(async (tx) => {
        const conversations = await tx.voiceConversation.findMany({
            where: { providerConversationKey: null },
            orderBy: { id: "asc" },
            take: batchSize,
            select: {
                id: true,
                providerId: true,
                providerConversationId: true,
            },
        });

        const conversationUpdates = conversations.map((row) => ({
            row,
            identity: createVoiceProviderConversationIdentity({
                providerId: row.providerId,
                providerConversationId: row.providerConversationId,
            }),
        }));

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

        return { conversationsUpdated, hasMore: conversations.length === batchSize };
    });
}
