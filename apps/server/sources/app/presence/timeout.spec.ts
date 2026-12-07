import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_MACHINE_PRESENCE_TIMEOUT_MS } from "@happier-dev/protocol/machines/machineReachabilityV1";

import { createDbMocks, installDbModuleMock } from "../api/testkit/dbMocks";

const { emitEphemeral, emitUpdate, expireSessionPublisherCandidates, scheduleTrackedSessionBadgeRefresh, emitPendingActivationHint } = vi.hoisted(() => ({
    emitEphemeral: vi.fn(),
    emitUpdate: vi.fn(),
    expireSessionPublisherCandidates: vi.fn(),
    scheduleTrackedSessionBadgeRefresh: vi.fn(),
    emitPendingActivationHint: vi.fn(),
}));
const dbMocks = createDbMocks({
    session: ["findMany", "findUnique", "updateMany", "updateManyAndReturn"],
    machine: ["findMany", "updateMany", "updateManyAndReturn"],
} as const);

const HOSTED_RECIPIENT_PROJECTION = {
    currentStorageState: "hosted",
    acceptedThroughServerSeq: null,
    materializationPublicationId: null,
    materializedThroughSourceAt: null,
    publishedThroughServerSeq: null,
    seq: 0,
    lastViewedSessionSeq: null,
    latestReadyEventSeq: null,
    latestReadyEventAt: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    meaningfulActivityAt: null,
    lastActiveAt: new Date(0),
} as const;

installDbModuleMock({ db: dbMocks.db });

vi.mock("@/app/events/eventRouter", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/app/events/eventRouter")>();
    return {
        ...actual,
        eventRouter: {
            ...actual.eventRouter,
            emitEphemeral,
            emitUpdate,
        },
    };
});

vi.mock("./sessionPublisherPresence", () => ({ expireSessionPublisherCandidates }));
vi.mock("@/app/activity/refreshAccountActivityBadgePushes", () => ({ scheduleTrackedSessionBadgeRefresh }));
vi.mock("@/app/session/pending/publishPendingMutation", () => ({ emitPendingActivationHint }));

vi.mock("@/utils/logging/log", () => ({ warn: vi.fn(), log: vi.fn() }));

// Cold owner loading is suite setup; the cases measure presence behavior with fake timers.
await import("./timeout");

beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:20:00.000Z"));
    dbMocks.reset();
    dbMocks.db.session.findMany.mockResolvedValue([]);
    dbMocks.db.session.findUnique.mockResolvedValue(HOSTED_RECIPIENT_PROJECTION);
    dbMocks.db.machine.findMany.mockResolvedValue([]);
    dbMocks.db.session.updateMany.mockResolvedValue({ count: 0 });
    dbMocks.db.machine.updateMany.mockResolvedValue({ count: 0 });
    dbMocks.db.session.updateManyAndReturn.mockResolvedValue([]);
    dbMocks.db.machine.updateManyAndReturn.mockResolvedValue([]);
    expireSessionPublisherCandidates.mockReset();
    expireSessionPublisherCandidates.mockResolvedValue([]);
    scheduleTrackedSessionBadgeRefresh.mockReset();
    scheduleTrackedSessionBadgeRefresh.mockResolvedValue(undefined);
    emitPendingActivationHint.mockResolvedValue(undefined);
});

afterEach(() => {
    vi.useRealTimers();
});

async function importTimeoutModule(): Promise<typeof import("./timeout")> {
    return await import("./timeout");
}

describe("presence timeout config", () => {
    it("uses default timeouts when env unset", async () => {
        const { resolvePresenceTimeoutConfig } = await importTimeoutModule();
        const config = resolvePresenceTimeoutConfig({});
        expect(config).toEqual({
            sessionTimeoutMs: 120_000,
            machineTimeoutMs: DEFAULT_MACHINE_PRESENCE_TIMEOUT_MS,
            tickMs: 60 * 1000,
        });
    });

    it("accepts env overrides", async () => {
        const { resolvePresenceTimeoutConfig } = await importTimeoutModule();
        const config = resolvePresenceTimeoutConfig({
            HAPPIER_PRESENCE_SESSION_TIMEOUT_MS: "35000",
            HAPPIER_PRESENCE_MACHINE_TIMEOUT_MS: "45000",
            HAPPIER_PRESENCE_TIMEOUT_TICK_MS: "1000",
        });
        expect(config).toEqual({ sessionTimeoutMs: 35_000, machineTimeoutMs: 45_000, tickMs: 1_000 });
    });

    it("falls back when env is invalid", async () => {
        const { resolvePresenceTimeoutConfig } = await importTimeoutModule();
        const config = resolvePresenceTimeoutConfig({
            HAPPIER_PRESENCE_SESSION_TIMEOUT_MS: "nope",
            HAPPIER_PRESENCE_MACHINE_TIMEOUT_MS: "0",
            HAPPIER_PRESENCE_TIMEOUT_TICK_MS: "-1",
        });
        expect(config).toEqual({
            sessionTimeoutMs: 120_000,
            machineTimeoutMs: DEFAULT_MACHINE_PRESENCE_TIMEOUT_MS,
            tickMs: 60 * 1000,
        });
    });
});

describe("runPresenceTimeoutTick", () => {
    const config = {
        sessionTimeoutMs: 10 * 60 * 1000,
        machineTimeoutMs: 10 * 60 * 1000,
        tickMs: 60 * 1000,
    };

    it("delegates exact session expiry and disseminates every committed participant cursor once", async () => {
        const { runPresenceTimeoutTick } = await importTimeoutModule();
        const oldActiveAt = new Date("2026-01-01T00:00:00.000Z");
        dbMocks.db.session.findMany.mockResolvedValue([
            { id: "s1", accountId: "u1", lastActiveAt: oldActiveAt },
            { id: "s2", accountId: "u2", lastActiveAt: oldActiveAt },
        ]);
        expireSessionPublisherCandidates.mockResolvedValue([
            {
                status: "expired",
                sessionId: "s1",
                activeAt: oldActiveAt,
                recipientCursors: [
                    { accountId: "u1", cursor: 101 },
                    { accountId: "u3", cursor: 103 },
                ],
                badgeAttentionChanged: true,
            },
            { status: "stale", sessionId: "s2" },
        ]);

        await runPresenceTimeoutTick(config);

        expect(dbMocks.db.session.updateMany).not.toHaveBeenCalled();
        expect(expireSessionPublisherCandidates).toHaveBeenCalledWith({
            candidates: [
                { sessionId: "s1", observedFence: oldActiveAt },
                { sessionId: "s2", observedFence: oldActiveAt },
            ],
        });
        expect(emitUpdate).toHaveBeenCalledTimes(2);
        expect(emitUpdate).toHaveBeenCalledWith(expect.objectContaining({
            userId: "u3",
            recipientFilter: { type: "all-interested-in-session", sessionId: "s1" },
        }));
        expect(scheduleTrackedSessionBadgeRefresh).toHaveBeenCalledTimes(1);
        expect(scheduleTrackedSessionBadgeRefresh).toHaveBeenCalledWith({
            badgeAttentionChanged: true,
            sessionId: "s1",
        });
        expect(emitEphemeral).toHaveBeenCalledTimes(1);
        expect(emitEphemeral).toHaveBeenNthCalledWith(
            1,
            expect.objectContaining({
                userId: "u1",
                payload: expect.objectContaining({ type: "activity", id: "s1", active: false }),
            }),
        );
    });

    it("re-emits the exact still-waiting activation hint after active presence expires", async () => {
        const { runPresenceTimeoutTick } = await importTimeoutModule();
        const oldActiveAt = new Date("2026-01-01T00:00:00.000Z");
        dbMocks.db.session.findMany.mockResolvedValue([
            { id: "s1", accountId: "u1", lastActiveAt: oldActiveAt },
        ]);
        expireSessionPublisherCandidates.mockResolvedValue([{
            status: "expired",
            sessionId: "s1",
            activeAt: oldActiveAt,
            recipientCursors: [{ accountId: "u1", cursor: 101 }],
            badgeAttentionChanged: false,
            activationHint: {
                activationTarget: { accountId: "u1", requestId: "pending-1" },
                pendingCount: 1,
                pendingBlockedCount: 0,
                pendingVersion: 8,
            },
        }]);

        await runPresenceTimeoutTick(config);

        expect(emitPendingActivationHint).toHaveBeenCalledWith({
            sessionId: "s1",
            changedByAccountId: "u1",
            pendingCount: 1,
            pendingBlockedCount: 0,
            pendingVersion: 8,
            recipientCursors: [{ accountId: "u1", cursor: 101 }],
            activationTarget: { accountId: "u1", requestId: "pending-1" },
        });
    });

    it("lets the next tick retry after a transient P2024 failure", async () => {
        const { runPresenceTimeoutTick } = await importTimeoutModule();
        const oldActiveAt = new Date("2026-01-01T00:00:00.000Z");
        dbMocks.db.session.findMany.mockResolvedValue([{ id: "s1", accountId: "u1", lastActiveAt: oldActiveAt }]);
        expireSessionPublisherCandidates
            .mockRejectedValueOnce(Object.assign(new Error("pool exhausted"), { code: "P2024" }))
            .mockResolvedValueOnce([{
                status: "expired",
                sessionId: "s1",
                activeAt: oldActiveAt,
                recipientCursors: [{ accountId: "u1", cursor: 101 }],
                badgeAttentionChanged: false,
            }]);

        await expect(runPresenceTimeoutTick(config)).rejects.toMatchObject({ code: 'P2024' });
        await runPresenceTimeoutTick(config);

        expect(expireSessionPublisherCandidates).toHaveBeenCalledTimes(2);
        expect(emitEphemeral).toHaveBeenCalledTimes(1);
    });

    it("does not clear a replacement fence discovered after the timeout scan", async () => {
        const { runPresenceTimeoutTick } = await importTimeoutModule();
        const oldActiveAt = new Date("2026-01-01T00:00:00.000Z");
        dbMocks.db.session.findMany.mockResolvedValue([
            { id: "s1", accountId: "u1", lastActiveAt: oldActiveAt },
            { id: "s2", accountId: "u2", lastActiveAt: oldActiveAt },
        ]);
        expireSessionPublisherCandidates.mockResolvedValue([
            { status: "stale", sessionId: "s1" },
            {
                status: "expired",
                sessionId: "s2",
                activeAt: oldActiveAt,
                recipientCursors: [{ accountId: "u2", cursor: 202 }],
                badgeAttentionChanged: false,
            },
        ]);

        await runPresenceTimeoutTick(config);

        expect(dbMocks.db.session.updateMany).not.toHaveBeenCalled();
        expect(emitEphemeral).toHaveBeenCalledTimes(1);
        expect(emitEphemeral).toHaveBeenCalledWith(expect.objectContaining({ userId: "u2" }));
    });

    it("reuses recipientProjection from expireSessionPublisherCandidates with zero N+1 session reads", async () => {
        const { runPresenceTimeoutTick } = await importTimeoutModule();
        const oldActiveAt = new Date("2026-01-01T00:00:00.000Z");
        const candidates = Array.from({ length: 5 }, (_, index) => ({
            id: `s-${index}`,
            accountId: `u-${index}`,
            lastActiveAt: oldActiveAt,
        }));
        dbMocks.db.session.findMany.mockResolvedValueOnce(candidates);
        expireSessionPublisherCandidates.mockResolvedValueOnce(
            candidates.map((candidate, index) => ({
                status: "expired" as const,
                sessionId: candidate.id,
                activeAt: oldActiveAt,
                recipientCursors: [{ accountId: candidate.accountId, cursor: 100 + index }],
                badgeAttentionChanged: false,
                recipientProjection: { ...HOSTED_RECIPIENT_PROJECTION, accountId: candidate.accountId },
            })),
        );

        await runPresenceTimeoutTick(config);

        expect(dbMocks.db.session.findUnique).not.toHaveBeenCalled();
        expect(emitUpdate).toHaveBeenCalledTimes(5);
        expect(emitEphemeral).toHaveBeenCalledTimes(5);
    });

    it("bounds session timeout expiry scans with deterministic orderBy and take, draining multi-batch waves", async () => {
        const { runPresenceTimeoutTick, SESSION_PRESENCE_EXPIRY_BATCH_SIZE } = await importTimeoutModule();
        const oldActiveAt = new Date("2026-01-01T00:00:00.000Z");
        const firstBatch = Array.from({ length: SESSION_PRESENCE_EXPIRY_BATCH_SIZE }, (_, index) => ({
            id: `s-${String(index).padStart(4, "0")}`,
            accountId: `u-${index}`,
            lastActiveAt: oldActiveAt,
        }));
        const secondBatch = [
            { id: "s-9999", accountId: "u-last", lastActiveAt: oldActiveAt },
        ];
        dbMocks.db.session.findMany
            .mockResolvedValueOnce(firstBatch)
            .mockResolvedValueOnce(secondBatch);
        expireSessionPublisherCandidates
            .mockResolvedValueOnce(firstBatch.map((candidate) => ({
                status: "expired" as const,
                sessionId: candidate.id,
                activeAt: oldActiveAt,
                recipientCursors: [],
                badgeAttentionChanged: false,
                recipientProjection: { ...HOSTED_RECIPIENT_PROJECTION, accountId: candidate.accountId },
            })))
            .mockResolvedValueOnce(secondBatch.map((candidate) => ({
                status: "expired" as const,
                sessionId: candidate.id,
                activeAt: oldActiveAt,
                recipientCursors: [],
                badgeAttentionChanged: false,
                recipientProjection: { ...HOSTED_RECIPIENT_PROJECTION, accountId: candidate.accountId },
            })));

        await runPresenceTimeoutTick(config);

        expect(dbMocks.db.session.findMany).toHaveBeenCalledTimes(2);
        expect(dbMocks.db.session.findMany).toHaveBeenNthCalledWith(1, expect.objectContaining({
            orderBy: [{ lastActiveAt: "asc" }, { id: "asc" }],
            take: SESSION_PRESENCE_EXPIRY_BATCH_SIZE,
        }));
        expect(expireSessionPublisherCandidates).toHaveBeenCalledTimes(2);
        expect(emitEphemeral).toHaveBeenCalledTimes(SESSION_PRESENCE_EXPIRY_BATCH_SIZE + 1);
    });

    it("paginates startup active Machine enrollment in bounded keyset pages", async () => {
        const { createMachinePresenceDeadlineOwner, MACHINE_PRESENCE_BOOTSTRAP_PAGE_SIZE } = await importTimeoutModule();
        const activeAt = new Date("2026-01-01T00:19:50.000Z");
        const firstPage = Array.from({ length: MACHINE_PRESENCE_BOOTSTRAP_PAGE_SIZE }, (_, index) => ({
            id: `m-${String(index).padStart(5, "0")}`,
            accountId: `u-${index}`,
            lastActiveAt: activeAt,
        }));
        const secondPage = [{ id: "m-99999", accountId: "u-last", lastActiveAt: activeAt }];
        dbMocks.db.machine.findMany
            .mockResolvedValueOnce(firstPage)
            .mockResolvedValueOnce(secondPage);

        const owner = createMachinePresenceDeadlineOwner(60_000);
        try {
            await owner.start();
        } finally {
            await owner.stop();
        }

        expect(dbMocks.db.machine.findMany).toHaveBeenCalledTimes(2);
        expect(dbMocks.db.machine.findMany).toHaveBeenNthCalledWith(1, expect.objectContaining({
            orderBy: { id: "asc" },
            take: MACHINE_PRESENCE_BOOTSTRAP_PAGE_SIZE,
        }));
        expect(dbMocks.db.machine.findMany).toHaveBeenNthCalledWith(2, expect.objectContaining({
            where: expect.objectContaining({ id: { gt: firstPage[firstPage.length - 1]!.id } }),
            orderBy: { id: "asc" },
            take: MACHINE_PRESENCE_BOOTSTRAP_PAGE_SIZE,
        }));
    });
});
