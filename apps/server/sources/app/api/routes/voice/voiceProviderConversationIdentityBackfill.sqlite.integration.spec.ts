import { spawnSync } from "node:child_process";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { runVoiceProviderIdentityBackfillOperator } from "@/app/voice/providerIdentityBackfill/operator";
import { backfillVoiceProviderConversationIdentityBatch } from "./voiceProviderConversationIdentityBackfill";
import * as voiceIdentity from "./voiceProviderConversationIdentity";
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
        return { account, conversation };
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
                if (request.model === "VoiceConversation") writes += 1;
            },
        });
        return {
            getWrites: () => writes,
            stop,
        };
    }

    it("batches collision verification reads on SQLite instead of issuing O(N) per-row SELECTs", async () => {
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

        let conversationReads = 0;
        const stopObserving = observeSqliteRequests({
            before: (request) => {
                const isRead = request.action === "findUnique"
                    || request.action === "findFirst"
                    || request.action === "findMany";
                if (isRead && request.model === "VoiceConversation") conversationReads += 1;
            },
        });
        try {
            const batch = await backfillVoiceProviderConversationIdentityBatch({ batchSize: 20 });
            expect(batch).toEqual({ conversationsUpdated: 12, hasMore: false });
        } finally {
            stopObserving();
        }

        // 1 selection read + 1 batched collision read (instead of 1 + 12).
        expect(conversationReads).toBe(2);

        for (const fixture of fixtures) {
            const expected = deriveVoiceProviderConversationKey({
                providerId: "elevenlabs_agents",
                providerConversationId: fixture.providerConversationId,
            });
            const conversation = await db.voiceConversation.findUniqueOrThrow({ where: { id: fixture.conversation.id } });
            expect(conversation.providerConversationKey).toBe(expected);
        }
    });

    it("refuses in-batch conversation digest collisions before issuing writes and without partial corruption", async () => {
        const innocent = await createLegacyIdentity({
            publicKey: "pk-voice-inbatch-innocent",
            providerConversationId: "conv-inbatch-innocent",
        });
        const dupA = await createLegacyIdentity({
            publicKey: "pk-voice-inbatch-dup-a",
            providerConversationId: "conv-inbatch-dup-a",
        });
        const dupB = await createLegacyIdentity({
            publicKey: "pk-voice-inbatch-dup-b",
            providerConversationId: "conv-inbatch-dup-b",
        });

        const sharedCollidingDigest = "f".repeat(64);
        const realCreate = voiceIdentity.createVoiceProviderConversationIdentity;
        const identitySpy = vi.spyOn(voiceIdentity, "createVoiceProviderConversationIdentity").mockImplementation((params) => {
            if (params.providerConversationId === "conv-inbatch-dup-a" || params.providerConversationId === "conv-inbatch-dup-b") {
                return { ...params, providerConversationKey: sharedCollidingDigest };
            }
            return realCreate(params);
        });

        const writes = observeBackfillWrites();
        try {
            await expect(backfillVoiceProviderConversationIdentityBatch({ batchSize: 20 }))
                .rejects.toBeInstanceOf(VoiceProviderConversationIdentityCollisionError);
            expect(writes.getWrites()).toBe(0);

            for (const fixture of [innocent, dupA, dupB]) {
                const conversation = await db.voiceConversation.findUniqueOrThrow({ where: { id: fixture.conversation.id } });
                expect(conversation.providerConversationKey).toBeNull();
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
                expect(conversation.providerConversationKey).toBeNull();
            }
        } finally {
            writes.stop();
            identitySpy.mockRestore();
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
            expect(conversation.providerConversationKey).toBeNull();
        }
    });

    it("runs the maintenance command on SQLite when no database provider is set", async () => {
        const { conversation } = await createLegacyIdentity({ publicKey: "pk-command", providerConversationId: "conv_command" });
        const env: NodeJS.ProcessEnv = { ...process.env, HAPPIER_SERVER_FLAVOR: "light" };
        delete env.HAPPIER_DB_PROVIDER;
        delete env.HAPPY_DB_PROVIDER;

        const run = spawnSync(process.execPath, ["./scripts/runTsx.mjs", "--tsconfig", "./tsconfig.exec.json",
            "./scripts/voiceProviderIdentityBackfill.ts", "run", "--batch-delay-ms=0"], { env, encoding: "utf8" });

        expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
        expect(await db.voiceConversation.findUniqueOrThrow({ where: { id: conversation.id } }))
            .toMatchObject({ providerConversationKey: expect.any(String) });
    }, 120_000);
});
