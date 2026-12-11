import { describe, expect, it, vi } from "vitest";
import { lazyActionSpecArray, lazyActionSpecRecord } from "./lazyActionSpecValue";

describe("W87 Bonus A — lazyActionSpecValue dense-array & post-init fast path", () => {
    it("preserves full lazy initialization, Fast Refresh $$typeof, getter/setter, extensibility, and skips getOwnPropertyDescriptors on dense arrays", () => {
        let initCalls = 0;
        let backing = 10;
        const rec = lazyActionSpecRecord(() => {
            initCalls += 1;
            const obj: Record<string, unknown> = { a: 1, b: "two" };
            Object.defineProperty(obj, "computed", {
                enumerable: true,
                configurable: true,
                get() {
                    return backing * 2;
                },
                set(next: number) {
                    backing = next;
                },
            });
            return obj;
        });

        // Fast Refresh probe before init must not trigger initialization.
        expect((rec as Record<string, unknown>).$$typeof).toBeUndefined();
        expect(initCalls).toBe(0);

        // First real read initializes once.
        expect(rec.a).toBe(1);
        expect(initCalls).toBe(1);
        expect(rec.b).toBe("two");
        expect(rec.computed).toBe(20);
        rec.computed = 25;
        expect(rec.computed).toBe(50);
        expect("a" in rec).toBe(true);
        expect("missing" in rec).toBe(false);
        expect(Object.keys(rec)).toEqual(["a", "b", "computed"]);
        expect(initCalls).toBe(1);

        // Plain frozen record (no accessors) fast path.
        let frozenInit = 0;
        const frozen = lazyActionSpecRecord(() => {
            frozenInit += 1;
            return Object.freeze({ x: 42, y: "ok" });
        });
        expect(frozen.x).toBe(42);
        expect(frozen.y).toBe("ok");
        expect("x" in frozen).toBe(true);
        expect(Object.isExtensible(frozen)).toBe(false);
        expect(frozenInit).toBe(1);

        // Dense frozen lazy array skips Object.getOwnPropertyDescriptors entirely.
        let arrInit = 0;
        const arr = lazyActionSpecArray(() => {
            arrInit += 1;
            return Object.freeze(["s1", "s2", "s3"] as const);
        });
        const descSpy = vi.spyOn(Object, "getOwnPropertyDescriptors");
        let descriptorCallsDuringInit = 0;
        let len = 0;
        let second: string | undefined;
        let frozenArr = false;
        try {
            len = arr.length;
            second = arr[1];
            frozenArr = Object.isFrozen(arr);
            descriptorCallsDuringInit = descSpy.mock.calls.length;
        } finally {
            descSpy.mockRestore();
        }
        expect(len).toBe(3);
        expect(second).toBe("s2");
        expect(frozenArr).toBe(true);
        expect(arrInit).toBe(1);
        expect(descriptorCallsDuringInit).toBe(0);
    });
});
