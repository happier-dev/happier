import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveFileChangesScope } from "./fileChangesScope";
import { deriveMachineResourceSuggestions, type MachineResourceSuggestionFacts } from "@/components/machines/resources/ask/machineResourceSuggestions";
import { createProjectSourcesController } from "@/components/projects/sources/projectSourcesController";

afterEach(() => {
    vi.restoreAllMocks();
});

describe("W73 Zero-Allocation Structural Equality Cost Contracts", () => {
    it("resolveFileChangesScope compares openingScope and current with 0 JSON.stringify calls", () => {
        const spy = vi.spyOn(JSON, "stringify");
        for (let i = 0; i < 20; i += 1) {
            const res = resolveFileChangesScope({
                storedScope: { kind: "turn", turnId: `turn-${i % 2}` },
                initialChanges: { kind: "turnCheckpoint", turnId: "turn-0", comparisonId: "cmp-1" } as never,
                sessionId: "sess-1",
                latestTurnId: "turn-0",
            });
            expect(res.turnId).toBe(i % 2 === 0 ? "turn-0" : "turn-1");
        }
        expect(spy).toHaveBeenCalledTimes(0);
    });

    it("deriveMachineResourceSuggestions retains unchanged suggestions with 0 JSON.stringify calls", () => {
        const facts: MachineResourceSuggestionFacts = {
            machine: { serverId: "srv-1", machineId: "mach-1", directory: "/repo", name: "Box" },
            online: true,
            asleep: false,
            calm: true,
            automationsEnabled: true,
        };
        const first = deriveMachineResourceSuggestions(facts);
        const spy = vi.spyOn(JSON, "stringify");
        for (let i = 0; i < 20; i += 1) {
            const next = deriveMachineResourceSuggestions(facts, first);
            expect(next).toBe(first);
        }
        expect(spy).toHaveBeenCalledTimes(0);
    });

    it("createProjectSourcesController load/filter checks run with 0 JSON.stringify calls for audience comparisons", async () => {
        const execute = vi.fn(async () => ({
            ok: true as const,
            result: {
                ok: true,
                sources: [],
                coverage: { complete: true, nextCursor: null },
            },
        }));
        const controller = createProjectSourcesController(
            { serverId: "srv-1", accountId: "acct-1" },
            execute as never,
        );
        const audience = [{ kind: "team" as const, teamId: "team-1" }];
        await controller.load("", undefined, audience as never);

        const spy = vi.spyOn(JSON, "stringify");
        for (let i = 0; i < 10; i += 1) {
            await controller.load("", undefined, [{ kind: "team" as const, teamId: "team-1" }] as never);
        }
        expect(spy).toHaveBeenCalledTimes(0);
        controller.dispose();
    });
});
