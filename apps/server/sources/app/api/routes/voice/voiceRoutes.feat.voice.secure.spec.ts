import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

import { createDbMocks, createDbTransactionMock, installDbModuleMock, installPrismaModuleMock, inTxPostgresControlStatementMock } from "../../testkit/dbMocks";
import { createEnvReset } from "../../testkit/env";
import { createRouteTestBuilder } from "../../testkit/routeTestBuilder";
import { hostedVoiceBridgeTestEnv } from "./hostedVoiceBridge.testkit";
import { homeConfigSnapshotPostgresQueryMock } from "../../../home/settings/homeConfigSnapshot.testkit";

const dbMocks = createDbMocks({
    homeSettings: ["findUnique"],
    homeGovernancePolicy: ["findUnique"],
} as const);
const dbTransaction = createDbTransactionMock(() => ({
    ...dbMocks.db,
    ...inTxPostgresControlStatementMock,
    ...homeConfigSnapshotPostgresQueryMock,
}));

installDbModuleMock(() => ({
    db: dbTransaction.wrapDb({ ...dbMocks.db, ...homeConfigSnapshotPostgresQueryMock }),
}));
installPrismaModuleMock(async () => ({
    ...await vi.importActual<typeof import("@/storage/prisma")>("@/storage/prisma"),
    getDbProviderFromEnv: () => "sqlite",
    withSqliteReadSnapshot: dbTransaction.readSnapshot,
}));

// Install the database boundary before loading the real routes once. Environment
// decisions are read at registration/request time, so cases only reset fixture state.
const { voiceRoutes } = await import("./voiceRoutes");

describe("voiceRoutes (secure)", () => {
    const resetVoiceEnv = createEnvReset();
    beforeEach(() => {
        dbMocks.reset();
        dbMocks.db.homeSettings.findUnique.mockResolvedValue(null);
        dbMocks.db.homeGovernancePolicy.findUnique.mockResolvedValue(null);
    });

    afterEach(() => resetVoiceEnv());

    it("returns 403 when voice is disabled", async () => {
        resetVoiceEnv({
            NODE_ENV: "production",
            HAPPIER_FEATURE_VOICE__ENABLED: "0",
            ...hostedVoiceBridgeTestEnv,
            VOICE_FREE_SESSIONS_PER_MONTH: "0",
            VOICE_MAX_CONCURRENT_SESSIONS: "1",
            VOICE_MAX_SESSION_SECONDS: "600",
        });

        const route = createRouteTestBuilder({
            method: "POST",
            path: "/v1/voice/token",
            registerRoutes(app) {
                voiceRoutes(app as any, () => false);
            },
        });
        const { reply } = await route.invoke({ userId: "u1", body: { sessionId: "s1" } });

        expect(reply.code).toHaveBeenCalledWith(403);
        expect(reply.send).toHaveBeenCalledWith(expect.objectContaining({ allowed: false, reason: "voice_disabled" }));
    });

    it("returns 403 when build policy denies voice even if voice is requested but misconfigured", async () => {
        resetVoiceEnv({
            NODE_ENV: "production",
            HAPPIER_FEATURE_VOICE__ENABLED: "1",
            HAPPIER_BUILD_FEATURES_DENY: "voice,voice.happierVoice",
            ...hostedVoiceBridgeTestEnv,
            VOICE_BRIDGE_INTERNAL_SECRET: undefined,
            VOICE_FREE_SESSIONS_PER_MONTH: "0",
            VOICE_MAX_CONCURRENT_SESSIONS: "1",
            VOICE_MAX_SESSION_SECONDS: "600",
        });

        const route = createRouteTestBuilder({
            method: "POST",
            path: "/v1/voice/token",
            registerRoutes(app) {
                voiceRoutes(app as any, () => false);
            },
        });
        const { reply } = await route.invoke({ userId: "u1", body: { sessionId: "s1" } });

        expect(reply.code).toHaveBeenCalledWith(403);
        expect(reply.send).toHaveBeenCalledWith(expect.objectContaining({ allowed: false, reason: "voice_disabled" }));
    });

    it("returns 503 when bridge attestation is not configured", async () => {
        resetVoiceEnv({
            NODE_ENV: "production",
            HAPPIER_FEATURE_VOICE__ENABLED: "1",
            ...hostedVoiceBridgeTestEnv,
            VOICE_BRIDGE_INTERNAL_SECRET: undefined,
            VOICE_FREE_SESSIONS_PER_MONTH: "0",
            VOICE_MAX_CONCURRENT_SESSIONS: "1",
            VOICE_MAX_SESSION_SECONDS: "600",
        });

        const route = createRouteTestBuilder({
            method: "POST",
            path: "/v1/voice/token",
            registerRoutes(app) {
                voiceRoutes(app as any, () => false);
            },
        });
        const { reply } = await route.invoke({ userId: "u1", body: { sessionId: "s1" } });

        expect(reply.code).toHaveBeenCalledWith(503);
        expect(reply.send).toHaveBeenCalledWith(expect.objectContaining({ allowed: false }));
    });

});
