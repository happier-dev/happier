import { describe, expect, it } from "vitest";

import { TransactionRetryGate, TransactionWriteLanes } from "@/storage/transactionRetryGate";

function flush(): Promise<void> {
    return new Promise((resolve) => setImmediate(resolve));
}

describe("TransactionRetryGate", () => {
    it("runs an exclusive attempt only after in-flight shared attempts finish, and holds back new ones", async () => {
        const gate = new TransactionRetryGate();
        const events: string[] = [];
        const first = await gate.acquire("shared", 1_000);

        const exclusive = gate.acquire("exclusive", 1_000).then((release) => {
            events.push("exclusive");
            return release;
        });
        const lateShared = gate.acquire("shared", 1_000).then((release) => {
            events.push("late-shared");
            return release;
        });
        await flush();
        expect(events).toEqual([]);

        first();
        const releaseExclusive = await exclusive;
        await flush();
        expect(events).toEqual(["exclusive"]);
        expect(gate.activeCount).toBe(1);

        releaseExclusive();
        (await lateShared)();
        expect(events).toEqual(["exclusive", "late-shared"]);
        expect(gate.activeCount).toBe(0);
        expect(gate.waitingCount).toBe(0);
    });

    it("stops waiting after maxWaitMs so a stuck transaction cannot stall writes", async () => {
        const gate = new TransactionRetryGate();
        const stuck = await gate.acquire("shared", 1_000);
        const startedAt = Date.now();
        const release = await gate.acquire("exclusive", 20);
        expect(Date.now() - startedAt).toBeGreaterThanOrEqual(15);
        // A timed-out waiter does not hold the gate, and the queue is clear for others.
        expect(gate.waitingCount).toBe(0);
        release();
        const next = await gate.acquire("shared", 1_000);
        next();
        stuck();
        expect(gate.activeCount).toBe(0);
    });

    it("takes the gate without waiting only when it is free right now", async () => {
        const gate = new TransactionRetryGate();
        const shared = gate.tryAcquire("shared");
        expect(shared).not.toBeNull();
        expect(gate.tryAcquire("exclusive")).toBeNull();
        expect(gate.tryAcquire("shared")).not.toBeNull();

        const gate2 = new TransactionRetryGate();
        const holder = await gate2.acquire("shared", 1_000);
        const queued = gate2.acquire("exclusive", 1_000);
        // A queued exclusive retry keeps new attempts out; tryAcquire does not join the queue.
        expect(gate2.tryAcquire("shared")).toBeNull();
        expect(gate2.waitingCount).toBe(1);
        holder();
        const releaseExclusive = await queued;
        expect(gate2.tryAcquire("shared")).toBeNull();
        releaseExclusive();
        const release = gate2.tryAcquire("exclusive");
        expect(release).not.toBeNull();
        release!();
        expect(gate2.activeCount).toBe(0);
    });

});

describe("TransactionWriteLanes", () => {
    it("runs holders of one lane in arrival order while other lanes proceed", async () => {
        const lanes = new TransactionWriteLanes();
        const events: string[] = [];
        const first = await lanes.acquire("account:a", 1_000);
        const second = lanes.acquire("account:a", 1_000).then((release) => { events.push("a2"); return release; });
        const third = lanes.acquire("account:a", 1_000).then((release) => { events.push("a3"); return release; });
        const other = await lanes.acquire("account:b", 1_000);
        events.push("b1");
        await flush();
        expect(events).toEqual(["b1"]);

        first();
        (await second)();
        (await third)();
        other();
        expect(events).toEqual(["b1", "a2", "a3"]);
        expect(lanes.activeLaneCount).toBe(0);
    });

    it("lets a waiter proceed without the lane once its wait is capped", async () => {
        const lanes = new TransactionWriteLanes();
        const stuck = await lanes.acquire("account:a", 1_000);
        const capped = await lanes.acquire("account:a", 5);
        capped();
        expect(lanes.activeLaneCount).toBe(1);
        stuck();
        expect(lanes.activeLaneCount).toBe(0);
    });
});
