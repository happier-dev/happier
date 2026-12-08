import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Tx } from "@/storage/inTx";

const mocks = vi.hoisted(() => ({
    getWorkflowPublicationAudienceInTx: vi.fn(),
    acquireSessionAccountCursorLocksInTx: vi.fn(),
    acquireDiscussionMutationAccountsInTx: vi.fn(),
}));

vi.mock("./workflowPublicationAudience", () => ({
    getWorkflowPublicationAudienceInTx: mocks.getWorkflowPublicationAudienceInTx,
}));

vi.mock("@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx", () => ({
    acquireSessionAccountCursorLocksInTx: mocks.acquireSessionAccountCursorLocksInTx,
}));

vi.mock("@/app/discussions/access", () => ({
    acquireDiscussionMutationAccountsInTx: mocks.acquireDiscussionMutationAccountsInTx,
}));

vi.mock("@/storage/db", () => ({
    db: {
        $transaction: async <T>(fn: (tx: Tx) => Promise<T>) => await fn(currentMockTx),
    },
}));

let currentMockTx: Tx;

import { inTx } from "@/storage/inTx";
import { acquireWorkflowPublicationLocksInTx } from "./acquireWorkflowPublicationLocksInTx";

function createMockTx() {
    const queryRawUnsafe = vi.fn(async (_sql: string, ..._args: unknown[]) => []);
    const tx = {
        $queryRaw: vi.fn(async () => [{ statement_timeout: "0" }]),
        $executeRawUnsafe: vi.fn(async () => 0),
        $queryRawUnsafe: queryRawUnsafe,
    } as unknown as Tx;
    return { tx, queryRawUnsafe };
}

describe("acquireWorkflowPublicationLocksInTx tx-scoped deduplication (W3-01)", () => {
    beforeEach(() => {
        vi.stubEnv("HAPPIER_DB_PROVIDER", "postgres");
        mocks.getWorkflowPublicationAudienceInTx.mockReset();
        mocks.acquireSessionAccountCursorLocksInTx.mockReset();
        mocks.acquireDiscussionMutationAccountsInTx.mockReset();
        mocks.acquireSessionAccountCursorLocksInTx.mockResolvedValue([]);
        mocks.acquireDiscussionMutationAccountsInTx.mockResolvedValue(undefined);
    });

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it("deduplicates repeated identical or subset scopes within the same transaction", async () => {
        const { tx, queryRawUnsafe } = createMockTx();
        currentMockTx = tx;
        mocks.getWorkflowPublicationAudienceInTx.mockResolvedValue({
            accountIds: ["acc-1"],
            sessionIds: ["sess-1"],
            runIds: ["run-1"],
        });

        await inTx(async (activeTx) => {
            await acquireWorkflowPublicationLocksInTx(activeTx, {
                accountId: "acc-1",
                automationIds: ["auto-1", "auto-2"],
                runIds: ["run-1"],
            });
            await acquireWorkflowPublicationLocksInTx(activeTx, {
                accountId: "acc-1",
                automationIds: ["auto-1"],
                runIds: ["run-1"],
            });
        });

        expect(mocks.getWorkflowPublicationAudienceInTx).toHaveBeenCalledTimes(1);
        expect(mocks.acquireSessionAccountCursorLocksInTx).toHaveBeenCalledTimes(1);
        expect(queryRawUnsafe).toHaveBeenCalledTimes(1);
    });

    it("re-runs census and acquires locks when new runIds or automationIds are added in the same tx", async () => {
        const { tx, queryRawUnsafe } = createMockTx();
        currentMockTx = tx;
        mocks.getWorkflowPublicationAudienceInTx
            .mockResolvedValueOnce({
                accountIds: ["acc-1"],
                sessionIds: ["sess-1"],
                runIds: ["run-1"],
            })
            .mockResolvedValueOnce({
                accountIds: ["acc-1", "acc-2"],
                sessionIds: ["sess-1", "sess-2"],
                runIds: ["run-1", "run-2"],
            });

        await inTx(async (activeTx) => {
            await acquireWorkflowPublicationLocksInTx(activeTx, {
                accountId: "acc-1",
                runIds: ["run-1"],
            });
            await acquireWorkflowPublicationLocksInTx(activeTx, {
                accountId: "acc-1",
                runIds: ["run-1", "run-2"],
            });
        });

        expect(mocks.getWorkflowPublicationAudienceInTx).toHaveBeenCalledTimes(2);
        expect(mocks.acquireSessionAccountCursorLocksInTx).toHaveBeenCalledTimes(2);
        expect(queryRawUnsafe).toHaveBeenCalledTimes(2);
        // Second raw run lock should only need to lock the newly added run-2.
        expect(queryRawUnsafe.mock.calls[1]?.[1]).toEqual(["run-2"]);
    });

    it("re-runs census on a new transaction attempt even if the underlying mock tx object is reused", async () => {
        const { tx, queryRawUnsafe } = createMockTx();
        currentMockTx = tx;
        mocks.getWorkflowPublicationAudienceInTx.mockResolvedValue({
            accountIds: ["acc-1"],
            sessionIds: [],
            runIds: ["run-1"],
        });

        await inTx(async (activeTx) => {
            await acquireWorkflowPublicationLocksInTx(activeTx, {
                accountId: "acc-1",
                runIds: ["run-1"],
            });
        });
        await inTx(async (activeTx) => {
            await acquireWorkflowPublicationLocksInTx(activeTx, {
                accountId: "acc-1",
                runIds: ["run-1"],
            });
        });

        expect(mocks.getWorkflowPublicationAudienceInTx).toHaveBeenCalledTimes(2);
        expect(mocks.acquireSessionAccountCursorLocksInTx).toHaveBeenCalledTimes(2);
        expect(queryRawUnsafe).toHaveBeenCalledTimes(2);
    });

    it("re-acquires locks when intent escalates from content to exclusive in the same tx", async () => {
        const { tx } = createMockTx();
        currentMockTx = tx;
        mocks.getWorkflowPublicationAudienceInTx.mockResolvedValue({
            accountIds: ["acc-1"],
            sessionIds: [],
            runIds: [],
        });

        await inTx(async (activeTx) => {
            await acquireWorkflowPublicationLocksInTx(activeTx, {
                accountId: "acc-1",
                automationIds: ["auto-1"],
            }, { intent: "content" });
            await acquireWorkflowPublicationLocksInTx(activeTx, {
                accountId: "acc-1",
                automationIds: ["auto-1"],
            }, { intent: "exclusive" });
        });

        expect(mocks.getWorkflowPublicationAudienceInTx).toHaveBeenCalledTimes(2);
        expect(mocks.acquireSessionAccountCursorLocksInTx).toHaveBeenCalledTimes(2);
    });

    it("re-runs census when a later call in the same tx widens narrowed scope flags", async () => {
        const { tx } = createMockTx();
        currentMockTx = tx;
        mocks.getWorkflowPublicationAudienceInTx
            .mockResolvedValueOnce({
                accountIds: ["acc-1"],
                sessionIds: [],
                runIds: ["run-1"],
                includedWatchers: false,
                includedFollowDestinations: false,
                includedManagedWakes: false,
            })
            .mockResolvedValueOnce({
                accountIds: ["acc-1", "acc-watcher"],
                sessionIds: [],
                runIds: ["run-1"],
                includedWatchers: true,
                includedFollowDestinations: true,
                includedManagedWakes: true,
            });

        await inTx(async (activeTx) => {
            await acquireWorkflowPublicationLocksInTx(activeTx, {
                accountId: "acc-1",
                runIds: ["run-1"],
                includeWatchers: false,
                includeFollowDestinations: false,
                includeManagedWakes: false,
            });
            await acquireWorkflowPublicationLocksInTx(activeTx, {
                accountId: "acc-1",
                runIds: ["run-1"],
            });
        });

        expect(mocks.getWorkflowPublicationAudienceInTx).toHaveBeenCalledTimes(2);
        expect(mocks.acquireSessionAccountCursorLocksInTx).toHaveBeenCalledTimes(2);
    });
});
