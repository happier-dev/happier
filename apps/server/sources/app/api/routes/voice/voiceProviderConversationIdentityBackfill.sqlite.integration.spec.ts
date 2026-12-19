import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/storage/db";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { runVoiceProviderIdentityBackfillOperator } from "@/app/voice/providerIdentityBackfill/operator";
import { backfillVoiceProviderConversationIdentityBatch } from "./voiceProviderConversationIdentityBackfill";
import {
    VoiceProviderConversationIdentityCollisionError,
    deriveVoiceProviderConversationKey,
} from "./voiceProviderConversationIdentity";

describe("voice provider conversation identity backfill batch reads and collisions (sqlite)", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-voice-identity-backfill-batch-",
            initAuth: true,
            initEncrypt: true,
        });
    }, 600_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        await db.voiceConversation.deleteMany().catch(() => {});
        await db.voiceSessionLease.deleteMany().catch(() => {});
        await db.account.deleteMany().catch(() => {});
    });

    async function createLegacyIdentity(params: Readonly<{
        publicKey: string;
        providerConversationId: string;
        providerConversationKey?: string | null;
    }>) {
        const account = await db.account.create({ data: { publicKey: params.publicKey }, select: { id: true } });
        const lease = await db.voiceSessionLease.create({
            data: {
                accountId: account.id,
                sessionId: null,
                periodKey: "2026-07",
                grantedBy: "subscription",
                reservedSeconds: 60,
                providerId: "elevenlabs_agents",
                providerConversationId: params.providerConversationId,
                providerConversationKey: params.providerConversationKey ?? null,
                providerBindingNonce: `nonce_${params.publicKey}`,
                expiresAt: new Date(Date.now() + 60_000),
            },
            select: { id: true },
        });
        const conversation = await db.voiceConversation.create({
            data: {
                accountId: account.id,
                leaseId: lease.id,
                providerId: "elevenlabs_agents",
                providerConversationId: params.providerConversationId,
                providerConversationKey: params.providerConversationKey ?? null,
                durationSeconds: 1,
            },
            select: { id: true },
        });
        return { account, lease, conversation };
    }

    function observeBackfillWrites() {
        let writes = 0;
        const stop = observeSqliteRequests({
            before: (request) => {
                const isWrite = request.action === "updateMany"
                    || request.action === "update"
                    || request.action === "create"
                    || request.action === "delete"
                    || request.action === "deleteMany";
                if (!isWrite) return;
                if (request.model === "VoiceConversation" || request.model === "VoiceSessionLease") {
                    writes += 1;
                }
            },
        });
        return {
            getWrites: () => writes,
            stop,
        };
    }

    it("batches collision verification reads and grouped lease updates on SQLite instead of issuing O(N) per-row SELECTs", async () => {
        const fixtures = [];
        for (let index = 0; index < 12; index += 1) {
            fixtures.push({
                providerConversationId: `conv-batch-read-${index}`,
                ...(await createLegacyIdentity({
                    publicKey: `pk-voice-batch-read-${index}`,
                    providerConversationId: `conv-batch-read-${index}`,
                })),
            });
        }
        // Add a second legacy lease sharing the same (accountId, providerId, providerConversationId)
        // to verify deduplicated batched collision reads and grouped updateMany writes.
        const sharedLease = await db.voiceSessionLease.create({
            data: {
                accountId: fixtures[0]!.account.id,
                sessionId: null,
                periodKey: "2026-07",
                grantedBy: "subscription",
                reservedSeconds: 60,
                providerId: "elevenlabs_agents",
                providerConversationId: fixtures[0]!.providerConversationId,
                providerConversationKey: null,
                providerBindingNonce: "nonce_pk-voice-batch-read-0-shared",
                expiresAt: new Date(Date.now() + 60_000),
            },
            select: { id: true },
        });

        let conversationReads = 0;
        let leaseReads = 0;
        let leaseUpdateWrites = 0;
        const stopObserving = observeSqliteRequests({
            before: (request) => {
                const isRead = request.action === "findUnique"
                    || request.action === "findFirst"
                    || request.action === "findMany";
                if (isRead && request.model === "VoiceConversation") conversationReads += 1;
                if (isRead && request.model === "VoiceSessionLease") leaseReads += 1;
                if (request.action === "updateMany" && request.model === "VoiceSessionLease") {
                    leaseUpdateWrites += 1;
                }
            },
        });
        try {
            const batch = await backfillVoiceProviderConversationIdentityBatch({ batchSize: 20 });
            expect(batch).toEqual({ conversationsUpdated: 12, leasesUpdated: 13, hasMore: false });
        } finally {
            stopObserving();
        }

        // 1 selection read + 1 batched collision read per table (instead of 1 + 12 and 1 + 13).
        expect(conversationReads).toBe(2);
        expect(leaseReads).toBe(2);
        // 13 leases across 12 distinct (providerId, providerConversationId, providerConversationKey) groups.
        expect(leaseUpdateWrites).toBe(12);

        for (const fixture of fixtures) {
            const expected = deriveVoiceProviderConversationKey({
                providerId: "elevenlabs_agents",
                providerConversationId: fixture.providerConversationId,
            });
            const conversation = await db.voiceConversation.findUniqueOrThrow({ where: { id: fixture.conversation.id } });
            const lease = await db.voiceSessionLease.findUniqueOrThrow({ where: { id: fixture.lease.id } });
            expect([conversation.providerConversationKey, lease.providerConversationKey]).toEqual([expected, expected]);
        }
        const sharedLeaseRow = await db.voiceSessionLease.findUniqueOrThrow({ where: { id: sharedLease.id } });
        expect(sharedLeaseRow.providerConversationKey).toBe(deriveVoiceProviderConversationKey({
            providerId: "elevenlabs_agents",
            providerConversationId: fixtures[0]!.providerConversationId,
        }));
    });

    it("refuses in-batch duplicate conversation identity collisions before issuing writes and without partial corruption", async () => {
        const innocent = await createLegacyIdentity({
            publicKey: "pk-voice-inbatch-innocent",
            providerConversationId: "conv-inbatch-innocent",
        });
        const dupA = await createLegacyIdentity({
            publicKey: "pk-voice-inbatch-dup-a",
            providerConversationId: "conv-inbatch-duplicate",
        });
        const dupB = await createLegacyIdentity({
            publicKey: "pk-voice-inbatch-dup-b",
            providerConversationId: "conv-inbatch-duplicate",
        });

        const writes = observeBackfillWrites();
        try {
            await expect(backfillVoiceProviderConversationIdentityBatch({ batchSize: 20 }))
                .rejects.toBeInstanceOf(VoiceProviderConversationIdentityCollisionError);
        } finally {
            writes.stop();
        }
        expect(writes.getWrites()).toBe(0);

        for (const fixture of [innocent, dupA, dupB]) {
            const conversation = await db.voiceConversation.findUniqueOrThrow({ where: { id: fixture.conversation.id } });
            const lease = await db.voiceSessionLease.findUniqueOrThrow({ where: { id: fixture.lease.id } });
            expect(conversation.providerConversationKey).toBeNull();
            expect(lease.providerConversationKey).toBeNull();
        }

        const outputs: unknown[] = [];
        const operatorResult = await runVoiceProviderIdentityBackfillOperator({
            mode: "run",
            provider: "sqlite",
            batchSize: 20,
            timeBudgetMs: 1_000,
            batchDelayMs: 0,
            writeResult: (value) => outputs.push(value),
        });
        expect(operatorResult).toEqual({ exitCode: 3, outcome: "collision" });
        expect(outputs.at(-1)).toMatchObject({
            outcome: "collision",
            operatorAction: expect.stringContaining("Phase B"),
        });

        for (const fixture of [innocent, dupA, dupB]) {
            const conversation = await db.voiceConversation.findUniqueOrThrow({ where: { id: fixture.conversation.id } });
            const lease = await db.voiceSessionLease.findUniqueOrThrow({ where: { id: fixture.lease.id } });
            expect(conversation.providerConversationKey).toBeNull();
            expect(lease.providerConversationKey).toBeNull();
        }
    });

    it("refuses persisted conversation collisions on identical raw identity without overwriting or partially mutating the batch", async () => {
        const sharedRawId = "conv-persisted-same-raw";
        const persistedKey = deriveVoiceProviderConversationKey({
            providerId: "elevenlabs_agents",
            providerConversationId: sharedRawId,
        });
        const persisted = await createLegacyIdentity({
            publicKey: "pk-voice-persisted-same-owner",
            providerConversationId: sharedRawId,
            providerConversationKey: persistedKey,
        });
        const innocent = await createLegacyIdentity({
            publicKey: "pk-voice-persisted-same-innocent",
            providerConversationId: "conv-persisted-same-innocent",
        });
        const colliding = await createLegacyIdentity({
            publicKey: "pk-voice-persisted-same-target",
            providerConversationId: sharedRawId,
        });

        const writes = observeBackfillWrites();
        try {
            await expect(backfillVoiceProviderConversationIdentityBatch({ batchSize: 20 }))
                .rejects.toBeInstanceOf(VoiceProviderConversationIdentityCollisionError);
        } finally {
            writes.stop();
        }
        expect(writes.getWrites()).toBe(0);

        const persistedRow = await db.voiceConversation.findUniqueOrThrow({ where: { id: persisted.conversation.id } });
        expect(persistedRow.providerConversationId).toBe(sharedRawId);
        expect(persistedRow.providerConversationKey).toBe(persistedKey);

        for (const fixture of [innocent, colliding]) {
            const conversation = await db.voiceConversation.findUniqueOrThrow({ where: { id: fixture.conversation.id } });
            const lease = await db.voiceSessionLease.findUniqueOrThrow({ where: { id: fixture.lease.id } });
            expect(conversation.providerConversationKey).toBeNull();
            expect(lease.providerConversationKey).toBeNull();
        }
    });

    it("refuses persisted conversation digest collisions with distinct raw IDs without overwriting or partial mutation", async () => {
        const targetRawId = "conv-persisted-digest-target";
        const collisionKey = deriveVoiceProviderConversationKey({
            providerId: "elevenlabs_agents",
            providerConversationId: targetRawId,
        });
        const persisted = await createLegacyIdentity({
            publicKey: "pk-voice-persisted-digest-owner",
            providerConversationId: "conv-persisted-digest-other-raw",
            providerConversationKey: collisionKey,
        });
        const innocent = await createLegacyIdentity({
            publicKey: "pk-voice-persisted-digest-innocent",
            providerConversationId: "conv-persisted-digest-innocent",
        });
        const target = await createLegacyIdentity({
            publicKey: "pk-voice-persisted-digest-target",
            providerConversationId: targetRawId,
        });

        const writes = observeBackfillWrites();
        try {
            await expect(backfillVoiceProviderConversationIdentityBatch({ batchSize: 20 }))
                .rejects.toBeInstanceOf(VoiceProviderConversationIdentityCollisionError);
        } finally {
            writes.stop();
        }
        expect(writes.getWrites()).toBe(0);

        const persistedRow = await db.voiceConversation.findUniqueOrThrow({ where: { id: persisted.conversation.id } });
        expect(persistedRow.providerConversationId).toBe("conv-persisted-digest-other-raw");
        expect(persistedRow.providerConversationKey).toBe(collisionKey);

        for (const fixture of [innocent, target]) {
            const conversation = await db.voiceConversation.findUniqueOrThrow({ where: { id: fixture.conversation.id } });
            const lease = await db.voiceSessionLease.findUniqueOrThrow({ where: { id: fixture.lease.id } });
            expect(conversation.providerConversationKey).toBeNull();
            expect(lease.providerConversationKey).toBeNull();
        }
    });

    it("refuses persisted lease digest collisions in the same account without overwriting or partial mutation", async () => {
        const account = await db.account.create({
            data: { publicKey: "pk-voice-persisted-lease-collision" },
            select: { id: true },
        });
        const targetRawId = "conv-lease-persisted-target";
        const collisionKey = deriveVoiceProviderConversationKey({
            providerId: "elevenlabs_agents",
            providerConversationId: targetRawId,
        });
        const commonLeaseData = {
            accountId: account.id,
            sessionId: null,
            periodKey: "2026-07",
            grantedBy: "subscription",
            reservedSeconds: 60,
            providerId: "elevenlabs_agents",
            expiresAt: new Date(Date.now() + 60_000),
        } as const;

        const persistedLease = await db.voiceSessionLease.create({
            data: {
                ...commonLeaseData,
                providerConversationId: "conv-lease-persisted-other-raw",
                providerConversationKey: collisionKey,
                providerBindingNonce: "nonce_lease_persisted_owner",
            },
            select: { id: true },
        });
        const innocentLease = await db.voiceSessionLease.create({
            data: {
                ...commonLeaseData,
                providerConversationId: "conv-lease-persisted-innocent",
                providerConversationKey: null,
                providerBindingNonce: "nonce_lease_persisted_innocent",
            },
            select: { id: true },
        });
        const targetLease = await db.voiceSessionLease.create({
            data: {
                ...commonLeaseData,
                providerConversationId: targetRawId,
                providerConversationKey: null,
                providerBindingNonce: "nonce_lease_persisted_target",
            },
            select: { id: true },
        });

        const writes = observeBackfillWrites();
        try {
            await expect(backfillVoiceProviderConversationIdentityBatch({ batchSize: 20 }))
                .rejects.toBeInstanceOf(VoiceProviderConversationIdentityCollisionError);
        } finally {
            writes.stop();
        }
        expect(writes.getWrites()).toBe(0);

        const persistedRow = await db.voiceSessionLease.findUniqueOrThrow({ where: { id: persistedLease.id } });
        expect(persistedRow.providerConversationId).toBe("conv-lease-persisted-other-raw");
        expect(persistedRow.providerConversationKey).toBe(collisionKey);

        for (const lease of [innocentLease, targetLease]) {
            const row = await db.voiceSessionLease.findUniqueOrThrow({ where: { id: lease.id } });
            expect(row.providerConversationKey).toBeNull();
        }
    });
});
