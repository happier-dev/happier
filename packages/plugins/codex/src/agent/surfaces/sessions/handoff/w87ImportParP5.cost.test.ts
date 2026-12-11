import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const fsState = vi.hoisted(() => ({
  trackVerify: false,
  lstatDelayMs: 0,
  lstatInFlight: 0,
  lstatMaxInFlight: 0,
  lstatCallCount: 0,
  reset() {
    this.trackVerify = false;
    this.lstatDelayMs = 0;
    this.lstatInFlight = 0;
    this.lstatMaxInFlight = 0;
    this.lstatCallCount = 0;
  },
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  return {
    ...actual,
    lstat: vi.fn(async (...args: Parameters<typeof actual.lstat>) => {
      const p = String(args[0]);
      if (fsState.lstatDelayMs > 0 && p.includes("sessions/") && p.endsWith(".jsonl")) {
        fsState.lstatCallCount += 1;
        // First 6 calls are pre-write inspection (already parallel); calls 7..12 are final verification
        if (fsState.trackVerify && fsState.lstatCallCount > 6) {
          fsState.lstatInFlight += 1;
          fsState.lstatMaxInFlight = Math.max(fsState.lstatMaxInFlight, fsState.lstatInFlight);
          try {
            await sleep(fsState.lstatDelayMs);
            return await actual.lstat(...args);
          } finally {
            fsState.lstatInFlight -= 1;
          }
        }
      }
      return actual.lstat(...args);
    }),
  };
});

import { importCodexSessionBundle } from "./import.js";

const tempDirs: string[] = [];
afterEach(async () => {
  fsState.reset();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("W9 Codex handoff import parallel final-verification cost contract", () => {
  it("overlaps read-only final verification across multi-file handoff bundles while keeping sequential write retirement semantics", async () => {
    const codexHome = await mkdtemp(join(tmpdir(), "w87-codex-import-"));
    tempDirs.push(codexHome);
    const sessionId = "0196a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
    const files = Array.from({ length: 6 }, (_, i) => {
      const line = JSON.stringify({
        type: "session_meta",
        payload: { id: sessionId, timestamp: `2026-06-22T10:0${i}:00.000Z`, cwd: "/repo" },
      }) + "\n";
      return {
        relativePath: `sessions/2026/06/22/rollout-2026-06-22T10-0${i}-00-${sessionId}.jsonl`,
        contentBase64: Buffer.from(line, "utf8").toString("base64"),
      };
    });

    fsState.reset();
    fsState.trackVerify = true;
    fsState.lstatDelayMs = 20;
    const imported = await importCodexSessionBundle({
      bundle: {
        agentId: "codex",
        remoteSessionId: sessionId,
        files,
        affinity: { backendMode: "appServer", source: { kind: "codexHome", home: "user" } },
      },
      targetPath: "/repo",
      env: { CODEX_HOME: codexHome },
    });
    expect(imported.remoteSessionId).toBe(sessionId);
    expect(fsState.lstatMaxInFlight).toBeGreaterThanOrEqual(4);
  });
});
