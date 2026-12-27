import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/storage/db";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { backfillVoiceProviderConversationIdentityBatch } from "./voiceProviderConversationIdentityBackfill";
import {
    VoiceProviderConversationIdentityCollisionError,
    deriveVoiceProviderConversationKey,
} from "./voiceProviderConversationIdentity";
import { runVoiceProviderIdentityBackfill, verifyVoiceProviderIdentityBackfillZero } from "@/app/voice/providerIdentityBackfill/run";
import { runVoiceProviderIdentityBackfillOperator } from "@/app/voice/providerIdentityBackfill/operator";
import { startVoiceProviderIdentityBackfillWorker } from "@/app/voice/providerIdentityBackfill/worker";

describe("voice provider conversation identity backfill (sqlite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-voice-identity-backfill-",
            initAuth: true,
            initEncrypt: true,
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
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

    it("backfills legacy conversations in bounded idempotent batches", async () => {
        const legacy = await createLegacyIdentity({
            publicKey: "pk-voice-backfill",
            providerConversationId: "conv_backfill",
        });

        const first = await backfillVoiceProviderConversationIdentityBatch({ batchSize: 1 });
        expect(first).toEqual({ conversationsUpdated: 1, hasMore: true });
        const expectedKey = deriveVoiceProviderConversationKey({
            providerId: "elevenlabs_agents",
            providerConversationId: "conv_backfill",
        });
        expect(await db.voiceConversation.findUnique({
            where: { id: legacy.conversation.id },
            select: { providerConversationKey: true },
        })).toEqual({ providerConversationKey: expectedKey });

        expect(await backfillVoiceProviderConversationIdentityBatch({ batchSize: 1 }))
            .toEqual({ conversationsUpdated: 0, hasMore: false });
    });

    it("settles a retained conversation at startup without reading any lease or counting again", async () => {
        const { conversation } = await createLegacyIdentity({
            publicKey: "pk-voice-backfill-terminal",
            providerConversationId: "conv_backfill_terminal",
        });
        const requests: string[] = [];
        const stop = observeSqliteRequests({ before: request => {
            if (request.model?.startsWith("Voice")) requests.push(`${request.model}.${request.action}`);
        } });
        try {
            await startVoiceProviderIdentityBackfillWorker().done;
        } finally { stop(); }
        const expected = deriveVoiceProviderConversationKey({
            providerId: "elevenlabs_agents",
            providerConversationId: "conv_backfill_terminal",
        });
        expect((await db.voiceConversation.findUniqueOrThrow({ where: { id: conversation.id } })).providerConversationKey).toBe(expected);
        expect(requests).toContain("VoiceConversation.updateMany");
        expect(requests.filter(request => request.startsWith("VoiceSessionLease") || request.endsWith("aggregate"))).toEqual([]);
    });

    it("fails closed without mutating a legacy row on an exact-identity collision", async () => {
        const targetId = "conv_backfill_target";
        const collisionKey = deriveVoiceProviderConversationKey({
            providerId: "elevenlabs_agents",
            providerConversationId: targetId,
        });
        await createLegacyIdentity({
            publicKey: "pk-voice-backfill-collision-owner",
            providerConversationId: "conv_backfill_other_raw",
            providerConversationKey: collisionKey,
        });
        const target = await createLegacyIdentity({
            publicKey: "pk-voice-backfill-collision-target",
            providerConversationId: targetId,
        });

        await expect(backfillVoiceProviderConversationIdentityBatch({ batchSize: 10 }))
            .rejects.toBeInstanceOf(VoiceProviderConversationIdentityCollisionError);
        expect(await db.voiceConversation.findUnique({
            where: { id: target.conversation.id },
            select: { providerConversationKey: true },
        })).toEqual({ providerConversationKey: null });
    });

    it("runs bounded batches, observes a concurrent legacy/live write, and resumes to zero", async () => {
        await createLegacyIdentity({
            publicKey: "pk-voice-backfill-runner-initial",
            providerConversationId: "conv_runner_initial",
        });
        let insertedDuringRun = false;

        const firstRun = await runVoiceProviderIdentityBackfill({
            batchSize: 1,
            timeBudgetMs: 5,
            batchDelayMs: 0,
            nowMs: (() => {
                const values = [0, 10];
                return () => values.shift() ?? 10;
            })(),
            onBatchCompleted: async () => {
                if (insertedDuringRun) return;
                insertedDuringRun = true;
                await createLegacyIdentity({
                    publicKey: "pk-voice-backfill-runner-legacy-live",
                    providerConversationId: "conv_runner_legacy_live",
                });
                const dualWriteId = "conv_runner_dual_write_live";
                await createLegacyIdentity({
                    publicKey: "pk-voice-backfill-runner-dual-live",
                    providerConversationId: dualWriteId,
                    providerConversationKey: deriveVoiceProviderConversationKey({
                        providerId: "elevenlabs_agents",
                        providerConversationId: dualWriteId,
                    }),
                });
            },
        });

        expect(firstRun).toMatchObject({
            stopReason: "time_budget",
            batches: 1,
            conversationsProcessed: 1,
            remainingConversations: 1,
        });

        const resumed = await runVoiceProviderIdentityBackfill({
            batchSize: 1,
            timeBudgetMs: 5_000,
            batchDelayMs: 0,
        });
        expect(resumed).toMatchObject({
            stopReason: "zero",
            remainingConversations: 0,
        });
    });

    it("does not start another manual backfill page when pacing consumes the remaining budget", async () => {
        await createLegacyIdentity({ publicKey: "pk-voice-paced-a", providerConversationId: "conv-paced-a" });
        await createLegacyIdentity({ publicKey: "pk-voice-paced-b", providerConversationId: "conv-paced-b" });

        let nowMs = 0;
        const run = await runVoiceProviderIdentityBackfill({
            batchSize: 1,
            timeBudgetMs: 5,
            batchDelayMs: 10,
            nowMs: () => nowMs,
            wait: async elapsedMs => { nowMs += elapsedMs; },
        });

        expect(run).toMatchObject({
            stopReason: "time_budget",
            batches: 1,
            conversationsProcessed: 1,
            remainingConversations: 1,
        });
        expect(await db.voiceConversation.count({ where: { providerConversationKey: null } })).toBe(1);
    });

    it("verifies zero twice and fails when a legacy row appears during the stability window", async () => {
        const initiallyZero = await verifyVoiceProviderIdentityBackfillZero({
            stabilityMs: 0,
        });
        expect(initiallyZero.stableZero).toBe(true);

        const becameNonZero = await verifyVoiceProviderIdentityBackfillZero({
            stabilityMs: 1_000,
            wait: async () => {
                await createLegacyIdentity({
                    publicKey: "pk-voice-backfill-zero-window",
                    providerConversationId: "conv_zero_window",
                });
            },
        });
        expect(becameNonZero).toEqual({
            stableZero: false,
            first: { conversations: 0 },
            second: { conversations: 1 },
        });
    });

    it("returns operator exit codes for partial runs, zero verification, collisions, and MySQL no-op", async () => {
        await createLegacyIdentity({
            publicKey: "pk-voice-backfill-operator-partial",
            providerConversationId: "conv_operator_partial",
        });
        const outputs: unknown[] = [];
        const nonzeroVerify = await runVoiceProviderIdentityBackfillOperator({
            mode: "verify",
            provider: "sqlite",
            stabilityMs: 0,
            writeResult: (value) => outputs.push(value),
        });
        expect(nonzeroVerify).toEqual({ exitCode: 2, outcome: "nonzero" });
        expect(outputs.at(-1)).toMatchObject({ phaseBReady: false });

        const partial = await runVoiceProviderIdentityBackfillOperator({
            mode: "run",
            provider: "sqlite",
            batchSize: 1,
            timeBudgetMs: 1,
            batchDelayMs: 0,
            writeResult: (value) => outputs.push(value),
        });
        expect(partial.exitCode).toBe(0);
        expect(outputs).not.toEqual([]);

        const verify = await runVoiceProviderIdentityBackfillOperator({
            mode: "verify",
            provider: "sqlite",
            stabilityMs: 1_000,
            writeResult: (value) => outputs.push(value),
        });
        expect(verify.exitCode).toBe(0);
        expect(outputs.at(-1)).toMatchObject({
            phaseBReady: true,
            stabilityMs: 1_000,
        });

        const collisionTargetId = "conv_operator_collision_target";
        const collisionKey = deriveVoiceProviderConversationKey({
            providerId: "elevenlabs_agents",
            providerConversationId: collisionTargetId,
        });
        await createLegacyIdentity({
            publicKey: "pk-voice-backfill-operator-collision-owner",
            providerConversationId: "conv_operator_collision_other",
            providerConversationKey: collisionKey,
        });
        await createLegacyIdentity({
            publicKey: "pk-voice-backfill-operator-collision-target",
            providerConversationId: collisionTargetId,
        });
        const collision = await runVoiceProviderIdentityBackfillOperator({
            mode: "run",
            provider: "sqlite",
            batchSize: 10,
            timeBudgetMs: 1_000,
            batchDelayMs: 0,
            writeResult: (value) => outputs.push(value),
        });
        expect(collision).toEqual({ exitCode: 3, outcome: "collision" });
        expect(outputs.at(-1)).toMatchObject({
            outcome: "collision",
            operatorAction: expect.stringContaining("Phase B"),
        });

        const mysql = await runVoiceProviderIdentityBackfillOperator({
            mode: "run",
            provider: "mysql",
            batchSize: 1,
            timeBudgetMs: 1,
            batchDelayMs: 0,
            writeResult: (value) => outputs.push(value),
        });
        expect(mysql).toEqual({ exitCode: 0, outcome: "not_applicable" });
    });

    it("reports an interrupted run as a failure instead of a successful partial rollout", async () => {
        await createLegacyIdentity({
            publicKey: "pk-voice-backfill-operator-interrupted",
            providerConversationId: "conv_operator_interrupted",
        });
        const controller = new AbortController();
        controller.abort();
        const outputs: unknown[] = [];

        const interrupted = await runVoiceProviderIdentityBackfillOperator({
            mode: "run",
            provider: "sqlite",
            batchSize: 1,
            timeBudgetMs: 1_000,
            batchDelayMs: 0,
            signal: controller.signal,
            writeResult: (value) => outputs.push(value),
        });

        expect(interrupted).toEqual({ exitCode: 130, outcome: "aborted" });
        expect(outputs.at(-1)).toEqual({
            exitCode: 130,
            outcome: "aborted",
            phaseBReady: false,
        });
    });

    it("resumes remaining rows after shutdown interrupts a committed page", async () => {
        const first = await createLegacyIdentity({ publicKey: "pk-voice-resume-a", providerConversationId: "conv-resume-a" });
        const second = await createLegacyIdentity({ publicKey: "pk-voice-resume-b", providerConversationId: "conv-resume-b" });
        const controller = new AbortController();
        const stopObserving = observeSqliteRequests({ after: request => {
            if (request.rawSql?.includes('UPDATE "VoiceConversation"')
                || (request.model === "VoiceConversation" && request.action === "updateMany")) controller.abort();
        } });
        try {
            await expect(runVoiceProviderIdentityBackfill({ batchSize: 1, signal: controller.signal }))
                .resolves.toMatchObject({ stopReason: "aborted", conversationsProcessed: 1 });
        } finally {
            stopObserving();
        }
        expect(await db.voiceConversation.count({ where: { providerConversationKey: null } })).toBe(1);
        const startup = startVoiceProviderIdentityBackfillWorker();
        await startup.done;
        for (const [fixture, providerConversationId] of [[first, "conv-resume-a"], [second, "conv-resume-b"]] as const) {
            const expected = deriveVoiceProviderConversationKey({ providerId: "elevenlabs_agents", providerConversationId });
            const conversation = await db.voiceConversation.findUniqueOrThrow({ where: { id: fixture.conversation.id } });
            expect(conversation.providerConversationKey).toBe(expected);
        }
    });
});
