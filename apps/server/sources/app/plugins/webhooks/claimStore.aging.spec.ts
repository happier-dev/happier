import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    findMany: vi.fn(),
    updateMany: vi.fn(),
    markAccountChanged: vi.fn(async () => undefined),
}));

vi.mock("@/storage/inTx", () => ({
    inReadSnapshot: async (fn: (tx: Readonly<{
        pluginWebhookDelivery: Readonly<{ findMany: typeof mocks.findMany }>;
    }>) => Promise<unknown>) => await fn({ pluginWebhookDelivery: { findMany: mocks.findMany } }),
    inTx: async (fn: (tx: Readonly<{
        pluginWebhookDelivery: Readonly<{ updateMany: typeof mocks.updateMany }>;
    }>) => Promise<unknown>) => await fn({
        pluginWebhookDelivery: { updateMany: mocks.updateMany },
    }),
}));
vi.mock("@/storage/prisma", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/storage/prisma")>();
    return { ...actual, getActivePrismaRuntime: () => actual.prismaRuntime };
});
vi.mock("./accountChange", () => ({
    markPluginWebhookAccountChangedInTxV1: mocks.markAccountChanged,
    markPluginWebhookAccountsChangedBatchInTxV1: mocks.markAccountChanged,
}));

import { ageOverduePluginWebhookDeliveriesV1 } from "./claimStore";

describe("plugin webhook overdue queue aging", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.updateMany.mockResolvedValue({ count: 1 });
    });

    it("selects retention-expired payloads independently of their retry schedule", async () => {
        const now = new Date("2026-08-10T00:00:00.000Z");
        mocks.findMany.mockResolvedValue([]);

        await ageOverduePluginWebhookDeliveriesV1({ now });

        expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                OR: [
                    {
                        nextAttemptAt: { lte: now },
                        offlineSinceAt: { lte: new Date("2026-08-03T00:00:00.000Z") },
                    },
                    { metadataDeleteAt: { lte: now } },
                ],
            }),
        }));
        expect(mocks.findMany.mock.calls[0]?.[0]?.where).not.toHaveProperty("nextAttemptAt");
    });

    it("ages only work whose exact target was already proven offline", async () => {
        const now = new Date("2026-08-10T00:00:00.000Z");
        mocks.findMany.mockResolvedValue([
            {
                id: "delivery-expired",
                accountId: "account-1",
                targetPluginId: "acme.github",
                revision: 5,
                attemptCount: 0,
                offlineSinceAt: new Date("2026-08-03T00:00:00.000Z"),
                metadataDeleteAt: new Date("2026-08-11T00:00:00.000Z"),
            },
        ]);

        await expect(ageOverduePluginWebhookDeliveriesV1({ now, batchSize: 100 })).resolves.toEqual({
            deadLettered: 1,
        });
        expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                state: "queued",
                OR: [
                    {
                        nextAttemptAt: { lte: now },
                        offlineSinceAt: { lte: new Date("2026-08-03T00:00:00.000Z") },
                    },
                    { metadataDeleteAt: { lte: now } },
                ],
            }),
            take: 100,
        }));
        expect(mocks.updateMany).toHaveBeenNthCalledWith(1, expect.objectContaining({
            where: expect.objectContaining({
                state: "queued",
                OR: [{
                    id: "delivery-expired", accountId: "account-1", targetPluginId: "acme.github",
                    revision: 5,
                    metadataDeleteAt: new Date("2026-08-11T00:00:00.000Z"),
                    nextAttemptAt: { lte: now },
                }],
            }),
            data: expect.objectContaining({
                state: "dead_letter",
                lastErrorCode: "target_offline",
                revision: { increment: 1 },
            }),
        }));
        expect(mocks.markAccountChanged).toHaveBeenCalledTimes(1);
    });

    it("expires never-claimed payload custody at the existing indexed delivery horizon", async () => {
        const now = new Date("2026-08-10T00:00:00.000Z");
        mocks.findMany.mockResolvedValue([{
            id: "delivery-never-claimed",
            accountId: "account-1",
            targetPluginId: "acme.github",
            revision: 2,
            attemptCount: 0,
            offlineSinceAt: null,
            metadataDeleteAt: now,
        }]);

        await expect(ageOverduePluginWebhookDeliveriesV1({ now, batchSize: 100 })).resolves.toEqual({
            deadLettered: 1,
        });
        expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                state: "queued",
                OR: expect.arrayContaining([{ metadataDeleteAt: { lte: now } }]),
            }),
        }));
        expect(mocks.updateMany).toHaveBeenCalledWith(expect.objectContaining({
            where: expect.objectContaining({
                OR: [{ id: "delivery-never-claimed", accountId: "account-1", targetPluginId: "acme.github", revision: 2, metadataDeleteAt: now }],
            }),
            data: expect.objectContaining({
                state: "dead_letter",
                lastErrorCode: "retention_expired",
                payloadPurgeAt: expect.any(Date),
                revision: { increment: 1 },
            }),
        }));
    });
});
