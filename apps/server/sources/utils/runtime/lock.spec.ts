import { execFileSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";

import { AsyncLock } from "./lock";

describe("AsyncLock bounded admission", () => {
    it("admits the supplied capacity and hands a released permit to the next waiter", async () => {
        vi.useFakeTimers();
        const lock = new AsyncLock(2);
        const entered: number[] = [];
        let releaseFirst!: () => void;
        let releaseSecond!: () => void;
        const firstHeld = new Promise<void>(resolve => { releaseFirst = resolve; });
        const secondHeld = new Promise<void>(resolve => { releaseSecond = resolve; });
        const operations = [
            lock.inLock(async () => { entered.push(1); await firstHeld; }),
            lock.inLock(async () => { entered.push(2); await secondHeld; }),
            lock.inLock(async () => { entered.push(3); }),
        ];
        try {
            await vi.advanceTimersByTimeAsync(0);
            expect(entered).toEqual([1, 2]);
            releaseFirst();
            await vi.advanceTimersByTimeAsync(0);
            expect(entered).toEqual([1, 2, 3]);
        } finally {
            releaseFirst();
            releaseSecond();
            await Promise.all(operations);
            vi.useRealTimers();
        }
    });

    it("removes an expired waiter without starting it later or blocking its ordinary neighbor", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000);
        try {
            const lock = new AsyncLock();
            let releaseFirst!: () => void;
            const first = lock.inLock(async () => await new Promise<void>((resolve) => { releaseFirst = resolve; }));
            await vi.advanceTimersByTimeAsync(0);

            const expiredOperation = vi.fn();
            const nextOperation = vi.fn(() => "next");
            const expired = lock.inLock(expiredOperation, { deadlineAtMs: 1_025 });
            const expiredRejection = expect(expired).rejects.toMatchObject({ name: "LockAdmissionDeadlineExceededError" });
            const next = lock.inLock(nextOperation);

            await vi.advanceTimersByTimeAsync(25);
            releaseFirst();
            await Promise.allSettled([first, expired, next]);

            await expiredRejection;
            expect(expiredOperation).not.toHaveBeenCalled();
            expect(nextOperation).toHaveBeenCalledOnce();
        } finally {
            vi.useRealTimers();
        }
    });

    it("hands off the permit past an expired waiter at the queue compaction boundary", () => {
        // Isolate the regression so a synchronous loop cannot wedge the test worker.
        const output = execFileSync(process.execPath, ["--experimental-transform-types", "--input-type=module", "--eval", `
            import assert from "node:assert/strict";
            import { mock } from "node:test";
            const { AsyncLock } = await import(process.argv[1]);
            mock.timers.enable({ apis: ["Date", "setTimeout"] });
            const lock = new AsyncLock();
            const holder = Promise.withResolvers();
            const first = lock.inLock(() => holder.promise);
            const queued = Array.from({ length: 64 }, (_, index) => lock.inLock(() => index));
            const expired = lock.inLock(() => assert.fail("Expired waiter entered"), { deadlineAtMs: Date.now() + 1 });
            const rejected = assert.rejects(expired, { name: "LockAdmissionDeadlineExceededError" });
            const tail = lock.inLock(() => "tail");
            mock.timers.tick(1);
            await rejected;
            console.log("expired waiter rejected");
            holder.resolve();
            assert.deepEqual(await Promise.all(queued), Array.from({ length: 64 }, (_, index) => index));
            assert.equal(await tail, "tail");
            await first;
            assert.equal(await lock.inLock(() => "next"), "next");
            console.log("queue drained");
        `, new URL("./lock.ts", import.meta.url).href], { encoding: "utf8", timeout: 5_000 });
        expect(output).toContain("queue drained");
    });
});
