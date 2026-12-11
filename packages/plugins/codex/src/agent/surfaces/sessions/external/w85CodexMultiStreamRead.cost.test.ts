import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const fsStats = vi.hoisted(() => ({
  track: false,
  readsByPath: new Map<string, number>(),
  activeReads: 0,
  peakReads: 0,
  delayMs: 25,
  reset() {
    this.track = false;
    this.readsByPath.clear();
    this.activeReads = 0;
    this.peakReads = 0;
  },
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: (async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      const key = String(args[0]);
      if (!fsStats.track || !key.endsWith(".jsonl")) return handle;
      const origRead = handle.read.bind(handle);
      (handle as any).read = async (...readArgs: any[]) => {
        const position = readArgs[3];
        // Only track forward delta reads at non-zero offset (the readJsonlFileForward loop!)
        const isDeltaRead = typeof position === "number" && position > 0;
        if (isDeltaRead) {
          fsStats.readsByPath.set(key, (fsStats.readsByPath.get(key) ?? 0) + 1);
          fsStats.activeReads += 1;
          if (fsStats.activeReads > fsStats.peakReads) fsStats.peakReads = fsStats.activeReads;
        }
        try {
          if (isDeltaRead) await new Promise((r) => setTimeout(r, fsStats.delayMs));
          return await (origRead as any)(...readArgs);
        } finally {
          if (isDeltaRead) fsStats.activeReads -= 1;
        }
      };
      return handle;
    }) as typeof actual.open,
  };
});

import { readAfterCodexExternalSessionTranscript } from "./transcriptSource.js";

const roots: string[] = [];
afterEach(async () => {
  fsStats.reset();
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

describe("W85 codex multi-stream readAfter parallelism cost contract", () => {
  it("reads multiple rollout streams concurrently during forward incremental reads", async () => {
    const root = await mkdtemp(join(tmpdir(), "w85-codex-streams-"));
    roots.push(root);
    const codexHome = join(root, "codex-home");
    const dayDir = join(codexHome, "sessions", "2026", "12", "11");
    await mkdir(dayDir, { recursive: true });

    const rootId = "11111111-1111-4111-8111-111111111111";
    const files: string[] = [];
    const rootFile = join(dayDir, `rollout-2026-12-11T00-00-00-${rootId}.jsonl`);
    await writeFile(rootFile, JSON.stringify({
      timestamp: "2026-12-11T00:00:00.000Z",
      type: "session_meta",
      payload: { id: rootId, timestamp: "2026-12-11T00:00:00.000Z", cwd: "/repo" },
    }) + "\n");
    files.push(rootFile);

    for (let i = 1; i <= 4; i++) {
      const subId = `22222222-2222-4222-8222-22222222222${i}`;
      const subFile = join(dayDir, `rollout-2026-12-11T00-00-0${i}-${subId}.jsonl`);
      await writeFile(subFile, JSON.stringify({
        timestamp: `2026-12-11T00:00:0${i}.000Z`,
        type: "session_meta",
        payload: {
          id: subId,
          session_id: rootId,
          timestamp: `2026-12-11T00:00:0${i}.000Z`,
          cwd: "/repo",
        },
      }) + "\n");
      files.push(subFile);
    }

    const baseParams = {
      source: { kind: "codexHome" as const, home: "user" as const },
      activeServerDir: join(root, "active-server"),
      env: { CODEX_HOME: codexHome } as NodeJS.ProcessEnv,
      remoteSessionId: rootId,
      maxBytes: 1_000_000,
      maxItems: 100,
    };

    const tail = await readAfterCodexExternalSessionTranscript({ ...baseParams, cursor: "tail" });
    expect(tail.tailCursor).toBeTruthy();

    for (let i = 0; i < files.length; i++) {
      await appendFile(files[i]!, JSON.stringify({
        timestamp: `2026-12-11T00:01:0${i}.000Z`,
        type: "response_item",
        payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: `stream msg ${i}` }] },
      }) + "\n");
    }

    fsStats.track = true;
    const page = await readAfterCodexExternalSessionTranscript({ ...baseParams, cursor: tail.tailCursor! });
    fsStats.track = false;

    expect(page.items.length).toBe(5);
    expect(fsStats.readsByPath.size).toBe(5);
    expect(fsStats.peakReads).toBeGreaterThanOrEqual(4);
  });
});
