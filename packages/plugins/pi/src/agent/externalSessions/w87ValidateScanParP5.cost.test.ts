import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const fsState = vi.hoisted(() => ({
  statDelayMs: 0,
  statInFlight: 0,
  statMaxInFlight: 0,
  watchPaths: new Set<string>(),
  reset() {
    this.statDelayMs = 0;
    this.statInFlight = 0;
    this.statMaxInFlight = 0;
    this.watchPaths.clear();
  },
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  return {
    ...actual,
    stat: vi.fn(async (...args: Parameters<typeof actual.stat>) => {
      const p = String(args[0]);
      if (fsState.statDelayMs > 0 && fsState.watchPaths.has(p)) {
        fsState.statInFlight += 1;
        fsState.statMaxInFlight = Math.max(fsState.statMaxInFlight, fsState.statInFlight);
        try {
          await sleep(fsState.statDelayMs);
          return await actual.stat(...args);
        } finally {
          fsState.statInFlight -= 1;
        }
      }
      return actual.stat(...args);
    }),
  };
});

import { createPiExternalSessionsContribution } from "./contribution.js";

const tempDirs: string[] = [];
afterEach(async () => {
  fsState.reset();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("W10 Pi validateCandidateScan parallel cost contract", () => {
  it("overlaps readDirectoryGeneration stat calls across visited workspace directories", async () => {
    const root = await mkdtemp(join(tmpdir(), "w87-pi-scan-"));
    tempDirs.push(root);
    const sessionsDir = join(root, "sessions");
    await mkdir(sessionsDir, { recursive: true });
    fsState.watchPaths.add(sessionsDir);
    for (let i = 0; i < 6; i += 1) {
      const wsDir = join(sessionsDir, `--workspace-${i}--`);
      await mkdir(wsDir, { recursive: true });
      fsState.watchPaths.add(wsDir);
      const header = JSON.stringify({
        type: "session",
        version: 3,
        id: `pi-sess-${i}`,
        timestamp: `2026-06-22T10:0${i}:00.000Z`,
        cwd: `/repo-${i}`,
      });
      const msg = JSON.stringify({
        type: "message",
        id: `m-${i}`,
        parentId: null,
        timestamp: `2026-06-22T10:0${i}:01.000Z`,
        message: { role: "user", content: `hello-${i}` },
      });
      await writeFile(join(wsDir, `2026-06-22T10-0${i}-00-000Z_pi-sess-${i}.jsonl`), `${header}\n${msg}\n`);
    }

    fsState.statDelayMs = 25;
    fsState.statInFlight = 0;
    fsState.statMaxInFlight = 0;
    const contribution = createPiExternalSessionsContribution({ env: {} });
    const res = await contribution.listCandidates({
      source: { kind: "piAgentDir", agentDir: root },
      maxItems: 20,
      searchTerm: "hello",
      signal: new AbortController().signal,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.candidates).toHaveLength(6);
    }
    expect(fsState.statMaxInFlight).toBeGreaterThanOrEqual(4);
  });
});
