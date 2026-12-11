import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const stats = vi.hoisted(() => ({
  activeReaddir: 0,
  peakReaddir: 0,
  delayMs: 15,
  reset() {
    this.activeReaddir = 0;
    this.peakReaddir = 0;
  },
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readdir: (async (...args: Parameters<typeof actual.readdir>) => {
      stats.activeReaddir += 1;
      if (stats.activeReaddir > stats.peakReaddir) stats.peakReaddir = stats.activeReaddir;
      try {
        await new Promise((r) => setTimeout(r, stats.delayMs));
        return await actual.readdir(...args);
      } finally {
        stats.activeReaddir -= 1;
      }
    }) as typeof actual.readdir,
  };
});

import { listAuggieSessionFiles } from "./source.js";

const roots: string[] = [];
afterEach(async () => {
  stats.reset();
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

describe("W85 auggie external session discovery parallelism cost contract", () => {
  it("reads project journal subdirectories concurrently rather than serially", async () => {
    const root = await mkdtemp(join(tmpdir(), "w85-auggie-disc-"));
    roots.push(root);
    const sessions = join(root, "sessions");
    const journals = join(root, "session-journals");
    await mkdir(sessions, { recursive: true });
    await mkdir(journals, { recursive: true });

    const ids: string[] = [];
    for (let i = 0; i < 6; i++) {
      const proj = join(journals, `project-${i}`);
      await mkdir(proj, { recursive: true });
      const id = `00000000-0000-4000-8000-00000000000${i}`;
      ids.push(id);
      await writeFile(join(proj, `2026-12-11T00-00-00.000Z_${id}.jsonl`), "{}\n");
    }

    const res = await listAuggieSessionFiles(
      { root, sessions, journals, source: { kind: "auggieHome", augmentHome: root } },
      new AbortController().signal,
    );

    expect(res.sources.size).toBe(6);
    for (const id of ids) expect(res.sources.has(id)).toBe(true);
    expect(stats.peakReaddir).toBeGreaterThanOrEqual(5);
  });
});
