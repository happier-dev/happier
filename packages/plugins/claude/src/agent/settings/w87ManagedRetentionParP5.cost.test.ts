import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const fsState = vi.hoisted(() => ({
  readDelayMs: 0,
  readInFlight: 0,
  readMaxInFlight: 0,
  reset() {
    this.readDelayMs = 0;
    this.readInFlight = 0;
    this.readMaxInFlight = 0;
  },
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  return {
    ...actual,
    readFile: vi.fn(async (...args: Parameters<typeof actual.readFile>) => {
      if (fsState.readDelayMs > 0) {
        fsState.readInFlight += 1;
        fsState.readMaxInFlight = Math.max(fsState.readMaxInFlight, fsState.readInFlight);
        try {
          await sleep(fsState.readDelayMs);
          return await actual.readFile(...args);
        } finally {
          fsState.readInFlight -= 1;
        }
      }
      return actual.readFile(...args);
    }),
  };
});

import { readClaudeManagedRetention } from "./managedRetention.js";

const tempDirs: string[] = [];
afterEach(async () => {
  fsState.reset();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("W11 Claude managedRetention parallel cost contract", () => {
  it("overlaps drop-in reads while preserving exact lexical override precedence and unreadable handling", async () => {
    const root = await mkdtemp(join(tmpdir(), "w87-claude-retention-"));
    tempDirs.push(root);
    const dropIns = join(root, "managed-settings.d");
    await mkdir(dropIns, { recursive: true });
    await writeFile(join(root, "managed-settings.json"), JSON.stringify({ cleanupPeriodDays: 10 }));
    for (let i = 1; i <= 6; i += 1) {
      await writeFile(join(dropIns, `0${i}-policy.json`), JSON.stringify({ cleanupPeriodDays: 10 + i }));
    }

    fsState.reset();
    fsState.readDelayMs = 25;
    const res = await readClaudeManagedRetention(root);
    expect(res).toEqual({ status: "present", rawDays: 16 });
    expect(fsState.readMaxInFlight).toBeGreaterThanOrEqual(4);

    // Malformed drop-in still returns unreadable
    await writeFile(join(dropIns, "09-bad.json"), "{broken");
    expect(await readClaudeManagedRetention(root)).toEqual({ status: "unreadable" });
  });
});
