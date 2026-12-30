import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const tracker = {
    readFileInFlight: 0,
    peakReadFileInFlight: 0,
    rmInFlight: 0,
    peakRmInFlight: 0,
    activeSkillRoots: new Set<string>(),
    peakConcurrentSkillRoots: 0,
    delayReadFileMs: 0,
    delayRmMs: 0,
};

vi.mock("node:fs/promises", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:fs/promises")>();
    return {
        ...actual,
        readFile: vi.fn(async (...args: Parameters<typeof actual.readFile>) => {
            const p = String(args[0]);
            const trackSession = tracker.delayReadFileMs > 0 && p.endsWith("session.json");
            const trackSkill = tracker.delayReadFileMs > 0 && p.endsWith("SKILL.md");
            if (trackSession) {
                tracker.readFileInFlight += 1;
                if (tracker.readFileInFlight > tracker.peakReadFileInFlight) {
                    tracker.peakReadFileInFlight = tracker.readFileInFlight;
                }
            }
            const rootKey = trackSkill ? p.split("/").slice(0, -2).join("/") : "";
            if (trackSkill) {
                tracker.activeSkillRoots.add(rootKey);
                if (tracker.activeSkillRoots.size > tracker.peakConcurrentSkillRoots) {
                    tracker.peakConcurrentSkillRoots = tracker.activeSkillRoots.size;
                }
            }
            if (trackSession || trackSkill) await delay(tracker.delayReadFileMs);
            try {
                return await actual.readFile(...args);
            } finally {
                if (trackSession) tracker.readFileInFlight -= 1;
                if (trackSkill) tracker.activeSkillRoots.delete(rootKey);
            }
        }),
        rm: vi.fn(async (...args: Parameters<typeof actual.rm>) => {
            const p = String(args[0]);
            const track = tracker.delayRmMs > 0 && p.includes("/skills/cache/");
            if (track) {
                tracker.rmInFlight += 1;
                if (tracker.rmInFlight > tracker.peakRmInFlight) tracker.peakRmInFlight = tracker.rmInFlight;
                await delay(tracker.delayRmMs);
            }
            try {
                return await actual.rm(...args);
            } finally {
                if (track) tracker.rmInFlight -= 1;
            }
        }),
    };
});

import { createSkillStore } from "./skillStore";
import { scanNativeSkillRoots } from "../native/scanNativeSkillRoots";

const scratch: string[] = [];
afterEach(async () => {
    tracker.delayReadFileMs = 0;
    tracker.delayRmMs = 0;
    tracker.peakReadFileInFlight = 0;
    tracker.peakRmInFlight = 0;
    tracker.peakConcurrentSkillRoots = 0;
    tracker.activeSkillRoots.clear();
    for (const dir of scratch.splice(0)) {
        await rm(dir, { recursive: true, force: true });
    }
});

describe("W80 Corridor 4 — CLI SkillStore & NativeSkillScan perf cost contracts", () => {
    it("runs skillStore readRoots and collect removals concurrently instead of serially", async () => {
        const home = await realpath(await mkdtemp(join(tmpdir(), "w80-skill-store-")));
        scratch.push(home);
        const scopeId = "fixture-home";
        const sessionsDir = join(home, "skills", "scopes", scopeId, "sessions");
        const cacheDir = join(home, "skills", "cache");
        await mkdir(sessionsDir, { recursive: true });
        await mkdir(cacheDir, { recursive: true });

        const digest = "a".repeat(64);
        for (let i = 0; i < 10; i += 1) {
            const sdir = join(sessionsDir, `sess-${i}`);
            await mkdir(sdir, { recursive: true });
            await writeFile(join(sdir, "session.json"), JSON.stringify({
                items: [{ skillId: `sk-${i}`, name: `sk-${i}`, digest: `sha256:${digest}` }],
            }));
        }
        await mkdir(join(cacheDir, digest), { recursive: true });
        for (let i = 0; i < 8; i += 1) {
            const stale = `${i.toString(16).padStart(64, "0")}`;
            await mkdir(join(cacheDir, stale), { recursive: true });
        }

        const store = createSkillStore({ happyHomeDir: home, scopeId });
        tracker.delayReadFileMs = 15;
        tracker.delayRmMs = 15;
        await store.collectSkillCache({ libraryDigests: [] });

        expect(tracker.peakReadFileInFlight).toBeGreaterThanOrEqual(4);
        expect(tracker.peakRmInFlight).toBeGreaterThanOrEqual(4);
    });

    it("overlaps candidate SKILL.md reads across multiple native roots concurrently", async () => {
        const home = await realpath(await mkdtemp(join(tmpdir(), "w80-native-skills-")));
        scratch.push(home);
        const roots = [".r1/skills", ".r2/skills", ".r3/skills", ".r4/skills"];
        for (let r = 0; r < roots.length; r += 1) {
            const skDir = join(home, roots[r]!, `skill-${r}`);
            await mkdir(skDir, { recursive: true });
            await writeFile(join(skDir, "SKILL.md"), `---\nname: skill-${r}\ndescription: desc ${r}\n---\nBody ${r}\n`);
        }

        tracker.delayReadFileMs = 20;
        const result = await scanNativeSkillRoots({
            purpose: "found",
            home,
            agents: [{
                agentId: "agent-a",
                nativeRoots: { user: roots.map((r) => r.split("/")) },
            }],
        });

        expect(result.items.map((i) => i.name)).toEqual(["skill-0", "skill-1", "skill-2", "skill-3"]);
        expect(tracker.peakConcurrentSkillRoots).toBeGreaterThanOrEqual(3);
    });
});
