import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fastifyRateLimit from "@fastify/rate-limit";
import { PGlite } from "@electric-sql/pglite";
import { voiceHeartbeatGraceMs } from "@happier-dev/protocol/voice/hostedVoice";
import { expect, it, vi } from "vitest";

import { applyPostgresMigrations } from "../../../../../scripts/prismaMigrations";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { voiceReconnectWindowMs } from "@/app/voice/hostedVoiceLeaseLifecycle";
import { sweepHostedVoiceLeases } from "@/app/voice/hostedVoiceLeaseSweeper";
import { db, initDbPglite, shutdownDbPglite } from "@/storage/db";
import { applyEnvValues, restoreEnv, snapshotEnv } from "@/testkit/env";
import { hostedVoiceBridgeTestEnv } from "./hostedVoiceBridge.testkit";
import { registerVoiceBridgeLeaseRoutes } from "./registerVoiceBridgeLeaseRoutes";
import { voiceRoutes } from "./voiceRoutes";

it("settles a dropped Hosted Voice call once and frees its unused credit on PGlite", async () => {
    const originalEnv = snapshotEnv();
    const root = await mkdtemp(join(tmpdir(), "happier-voice-sweep-pglite-"));
    let app: ReturnType<typeof createAuthenticatedTestApp> | undefined;
    let callbacks: ReturnType<typeof createAuthenticatedTestApp> | undefined;
    let initialized = false;
    try {
        const database = new PGlite(root);
        try {
            await applyPostgresMigrations({ db: database, migrationsDir: join(process.cwd(), "prisma/migrations") });
        } finally {
            await database.close();
        }
        applyEnvValues({
            HAPPIER_DB_PROVIDER: "pglite",
            HAPPY_DB_PROVIDER: "pglite",
            HAPPIER_SERVER_LIGHT_DB_DIR: root,
            HAPPY_SERVER_LIGHT_DB_DIR: root,
            HAPPIER_FEATURE_VOICE__ENABLED: "true",
            VOICE_FREE_MINUTES_PER_MONTH: "2",
            VOICE_MAX_SESSION_SECONDS: "120",
            VOICE_MAX_CONCURRENT_SESSIONS: "1",
            ...hostedVoiceBridgeTestEnv,
        });
        await initDbPglite();
        initialized = true;
        vi.useFakeTimers({ toFake: ["Date"] });
        const startedAt = Date.parse("2026-12-15T12:00:00Z");
        vi.setSystemTime(startedAt);
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const publicApi = app = createAuthenticatedTestApp();
        await publicApi.register(fastifyRateLimit, { global: false });
        voiceRoutes(publicApi, () => true);
        const internalApi = callbacks = createAuthenticatedTestApp();
        registerVoiceBridgeLeaseRoutes(internalApi);
        const mint = () => publicApi.inject({
            method: "POST",
            url: "/v1/voice/token",
            headers: { "x-test-user-id": account.id },
            payload: {},
        });
        const admission = await mint();
        expect(admission.statusCode, admission.body).toBe(200);
        const { leaseId } = admission.json();
        expect(admission.json()).toMatchObject({ reservedSeconds: 120 });
        const post = (action: string, payload: object) => internalApi.inject({
            method: "POST",
            url: `/internal/voice/leases/${leaseId}/${action}`,
            headers: { authorization: `Bearer ${hostedVoiceBridgeTestEnv.VOICE_BRIDGE_INTERNAL_SECRET}` },
            payload: { sessionId: "lost-call", ...payload },
        });
        expect((await post("claim", {})).statusCode).toBe(200);
        const heartbeatAt = startedAt + 15_000;
        vi.setSystemTime(heartbeatAt);
        expect((await post("heartbeat", { durationSeconds: 15 })).statusCode).toBe(200);

        const staleAt = heartbeatAt + voiceHeartbeatGraceMs;
        vi.setSystemTime(staleAt);
        await sweepHostedVoiceLeases();
        expect(await db.voiceSessionLease.findUniqueOrThrow({ where: { id: leaseId } }))
            .toMatchObject({ endedAt: new Date(staleAt) });

        vi.setSystemTime(staleAt + voiceReconnectWindowMs);
        await sweepHostedVoiceLeases();
        await sweepHostedVoiceLeases();
        expect(await db.voiceConversation.findMany({ where: { leaseId }, select: { durationSeconds: true } }))
            .toEqual([{ durationSeconds: 15 }]);
        const nextAdmission = await mint();
        expect(nextAdmission.statusCode, nextAdmission.body).toBe(200);
        expect(nextAdmission.json()).toMatchObject({ reservedSeconds: 105 });
    } finally {
        try {
            await Promise.all([app?.close(), callbacks?.close()]);
        } finally {
            vi.useRealTimers();
            try {
                if (initialized) await shutdownDbPglite();
            } finally {
                restoreEnv(originalEnv);
                await rm(root, { recursive: true, force: true });
            }
        }
    }
}, 120_000);
