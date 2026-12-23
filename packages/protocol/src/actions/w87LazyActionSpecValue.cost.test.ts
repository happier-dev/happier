import { describe, expect, it, vi } from "vitest";
import { lazyActionSpecArray, lazyActionSpecRecord } from "./lazyActionSpecValue";
import { PUBLIC_ACTION_INPUT_SCHEMAS, PUBLIC_ACTION_OUTPUT_SCHEMAS, SIGNED_ROOT_ACTION_OUTPUT_SCHEMAS } from "./actionSpecs.js";
import * as actionSpecDefinition from "./specs/definition.js";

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
    it("resolves single-key schema record reads without materializing unrelated Action spec families", () => {
        let fullInits = 0;
        const single = lazyActionSpecRecord(
            () => {
                fullInits += 1;
                return Object.freeze({ alpha: 1, beta: 2 });
            },
            (key) => (key === "alpha" ? { found: true, value: 1 } : { found: false }),
        );
        expect(single.alpha).toBe(1);
        expect("alpha" in single).toBe(true);
        expect("missing" in single).toBe(false);
        expect(fullInits).toBe(0);
        // Enumeration still materializes the full record identically.
        expect(Object.keys(single)).toEqual(["alpha", "beta"]);
        expect(fullInits).toBe(1);

        const defineSpy = vi.spyOn(actionSpecDefinition, "defineActionSpecs");
        try {
            const signedOut = SIGNED_ROOT_ACTION_OUTPUT_SCHEMAS["workflow.run.start"];
            const pubIn = PUBLIC_ACTION_INPUT_SCHEMAS["workflow.run.start"];
            const pubOut = PUBLIC_ACTION_OUTPUT_SCHEMAS["workflow.run.start"];
            expect(signedOut).toBeDefined();
            expect(pubIn).toBeDefined();
            expect(pubOut).toBeDefined();
            // Must resolve only the workflow family (<= 2 calls), never all 16+ Action spec families.
            expect(defineSpy.mock.calls.length).toBeLessThanOrEqual(2);
            expect((SIGNED_ROOT_ACTION_OUTPUT_SCHEMAS as Record<string, unknown>)["not.an.action"]).toBeUndefined();
            expect("workflow.run.start" in SIGNED_ROOT_ACTION_OUTPUT_SCHEMAS).toBe(true);
            expect("not.an.action" in SIGNED_ROOT_ACTION_OUTPUT_SCHEMAS).toBe(false);
            expect(defineSpy.mock.calls.length).toBeLessThanOrEqual(2);
        } finally {
            defineSpy.mockRestore();
        }
    });
});
