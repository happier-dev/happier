import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { hostedVoiceBridgeTestEnv } from "./hostedVoiceBridge.testkit";
import { hostedRealtimeBridgeProviderId } from "@/voice/providers/hostedRealtimeBridge";

import { createDbMocks, createDbTransactionMock, installDbModuleMock, installPrismaModuleMock } from "../../testkit/dbMocks";
import { createEnvReset } from "../../testkit/env";
import { createRouteTestBuilder } from "../../testkit/routeTestBuilder";

const logSpy = vi.hoisted(() => vi.fn());

vi.mock("@/utils/logging/log", () => ({ log: logSpy }));

const dbMocks = createDbMocks({
    homeSettings: ["findUnique"],
    homeGovernancePolicy: ["findUnique"],
    voiceSessionLease: ["findFirst", "findUnique", "updateMany"],
    voiceConversation: ["findUnique", "findFirst", "create"],
} as const);

const leaseFindFirst = dbMocks.db.voiceSessionLease.findFirst;
const leaseUpdateMany = dbMocks.db.voiceSessionLease.updateMany;
const conversationCreate = dbMocks.db.voiceConversation.create;
const conversationFindUnique = dbMocks.db.voiceConversation.findUnique;
const conversationFindFirst = dbMocks.db.voiceConversation.findFirst;
const dbTransactionMock = createDbTransactionMock(() => dbMocks.db);

installDbModuleMock(() => ({
    db: dbTransactionMock.wrapDb(dbMocks.db),
}));
// The database boundary is an in-memory SQLite stand-in, not a generated Prisma client.
// Its failure fixture throws a plain Error, not a Prisma-coded database error.
installPrismaModuleMock(async () => {
    const actual = await vi.importActual<typeof import("@/storage/prisma")>("@/storage/prisma");
    return {
        ...actual,
        getDbProviderFromEnv: () => "sqlite",
        isPrismaErrorCode: () => false,
        withSqliteReadSnapshot: dbTransactionMock.readSnapshot,
    };
});

// Keep the real route graph for this file; request configuration remains live.
const { voiceRoutes } = await import("./voiceRoutes");

describe("voiceRoutes (session complete)", () => {
    const resetVoiceEnv = createEnvReset();
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        vi.clearAllMocks();
        dbMocks.reset();
        dbMocks.db.homeSettings.findUnique.mockResolvedValue(null);
        dbMocks.db.homeGovernancePolicy.findUnique.mockResolvedValue(null);
        resetVoiceEnv({
            HAPPIER_FEATURE_VOICE__ENABLED: "1",
            ...hostedVoiceBridgeTestEnv,
        });
        const lease = {
            id: "lease_1",
            accountId: "u1",
            providerId: hostedRealtimeBridgeProviderId,
            reservedSeconds: 60,
            packReservedSeconds: 0,
            purpose: "conversation",
            providerUsage: null,
            providerBindingNonce: "nonce_lease_1",
            providerConversationId: "conv_123",
            attestedDurationSeconds: 42,
            claimedAt: new Date(Date.now() - 42_000),
            endedAt: new Date(),
            expiresAt: new Date(Date.now() + 60_000),
            grantedBy: "free",
            periodKey: "2026-11",
        };
        leaseFindFirst.mockResolvedValue(lease);
        dbMocks.db.voiceSessionLease.findUnique.mockResolvedValue(lease);
        leaseUpdateMany.mockResolvedValue({ count: 1 });
        conversationCreate.mockResolvedValue({ id: "vc_1" });
        conversationFindUnique.mockResolvedValue(null);
        conversationFindFirst.mockResolvedValue(null);
        globalThis.fetch = vi.fn() as any;
    });

    afterEach(() => {
        resetVoiceEnv();
        globalThis.fetch = originalFetch;
    });

    function renderedLogs(): string {
        return logSpy.mock.calls
            .flatMap((call) => call.map((value) => (typeof value === "string" ? value : JSON.stringify(value))))
            .join(" ");
    }

    it("starts digest and legacy lookups together and gives the digest row precedence", async () => {
        let finishKey!: (value: unknown) => void;
        let keyStarted!: () => void;
        const started = new Promise<void>(resolve => { keyStarted = resolve; });
        conversationFindUnique.mockImplementationOnce(() => {
            keyStarted();
            return new Promise(resolve => { finishKey = resolve; });
        });
        conversationFindFirst.mockResolvedValueOnce({ accountId: "another-account", leaseId: "other-lease" });
        leaseFindFirst.mockResolvedValue({ ...await leaseFindFirst(), grantedBy: "free", periodKey: "2026-11" });
        const { createAuthenticatedTestApp } = await import('../../testkit/sqliteFastify');
        const app = createAuthenticatedTestApp();
        const { registerVoiceSessionCompleteRoute } = await import('./registerVoiceSessionCompleteRoute');
        registerVoiceSessionCompleteRoute(app);
        const pending = app.inject({ method: "POST", url: "/v1/voice/session/complete",
            headers: { "x-test-user-id": "u1" }, payload: { leaseId: "lease_1", providerConversationId: "conv_123" } });
        await started;
        expect.soft(conversationFindFirst, "legacy read starts before digest read settles").toHaveBeenCalledTimes(1);
        const { createVoiceProviderConversationIdentity } = await import('./voiceProviderConversationIdentity');
        finishKey({ id: "key-row", accountId: "u1", leaseId: "lease_1",
            ...createVoiceProviderConversationIdentity({ providerId: hostedRealtimeBridgeProviderId, providerConversationId: "conv_123" }),
            durationSeconds: 42, grantedBy: "free", grantPeriodKey: "2026-11" });
        const response = await pending;
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ ok: true, durationSeconds: 42 });
        await app.close();
    });

    it("stores durable duration for a valid lease", async () => {

        const route = createRouteTestBuilder({
            method: "POST",
            path: "/v1/voice/session/complete",
            registerRoutes(app) {
                voiceRoutes(app as any, () => false);
            },
        });
        const { response: res, reply } = await route.invoke({
            userId: "u1",
            body: { leaseId: "lease_1", providerConversationId: "conv_123" },
        });

        expect(reply.code).not.toHaveBeenCalled();
        expect(res).toEqual(expect.objectContaining({ ok: true, durationSeconds: 42 }));
        expect(globalThis.fetch).not.toHaveBeenCalled();
        expect(conversationCreate).toHaveBeenCalledTimes(1);
    });

    it("returns 404 when Happier Voice is disabled", async () => {
        resetVoiceEnv({ HAPPIER_FEATURE_VOICE__ENABLED: "0" });

        const route = createRouteTestBuilder({
            method: "POST",
            path: "/v1/voice/session/complete",
            registerRoutes(app) {
                voiceRoutes(app as any, () => false);
            },
        });
        const { response: res, reply } = await route.invoke({
            userId: "u1",
            body: { leaseId: "lease_1", providerConversationId: "conv_123" },
        });

        expect(reply.code).toHaveBeenCalledWith(404);
        expect(res).toEqual({ ok: false, reason: "not_found" });
        expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    it("returns 503 when persisting the conversation fails", async () => {
        conversationCreate.mockRejectedValueOnce(new Error("db-down"));

        const route = createRouteTestBuilder({
            method: "POST",
            path: "/v1/voice/session/complete",
            registerRoutes(app) {
                voiceRoutes(app as any, () => false);
            },
        });
        const { response: res, reply } = await route.invoke({
            userId: "u1",
            body: { leaseId: "lease_1", providerConversationId: "conv_123" },
        });

        expect(reply.code).toHaveBeenCalledWith(503);
        expect(res).toEqual({ ok: false, reason: "upstream_error" });
        expect(renderedLogs()).not.toContain("lease_1");
        expect(renderedLogs()).not.toContain("conv_123");
    });

    it("returns 404 when the session differs from the durable binding", async () => {
        dbMocks.db.voiceSessionLease.findUnique.mockResolvedValue({
            ...await leaseFindFirst(), providerConversationId: "different-session",
        });

        const route = createRouteTestBuilder({
            method: "POST",
            path: "/v1/voice/session/complete",
            registerRoutes(app) {
                voiceRoutes(app as any, () => false);
            },
        });
        const { response: res, reply } = await route.invoke({
            userId: "u1",
            body: { leaseId: "lease_1", providerConversationId: "conv_123" },
        });

        expect(reply.code).toHaveBeenCalledWith(404);
        expect(res).toEqual({ ok: false, reason: "not_found" });
        expect(conversationCreate).not.toHaveBeenCalled();
    });

});
