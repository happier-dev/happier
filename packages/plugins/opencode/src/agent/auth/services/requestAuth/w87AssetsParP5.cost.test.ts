import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const fsState = vi.hoisted(() => ({
  rmDelayMs: 0,
  rmInFlight: 0,
  rmMaxInFlight: 0,
  mkdirDelayMs: 0,
  mkdirInFlight: 0,
  mkdirMaxInFlight: 0,
  reset() {
    this.rmDelayMs = 0;
    this.rmInFlight = 0;
    this.rmMaxInFlight = 0;
    this.mkdirDelayMs = 0;
    this.mkdirInFlight = 0;
    this.mkdirMaxInFlight = 0;
  },
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  return {
    ...actual,
    rm: vi.fn(async (...args: Parameters<typeof actual.rm>) => {
      if (fsState.rmDelayMs > 0) {
        fsState.rmInFlight += 1;
        fsState.rmMaxInFlight = Math.max(fsState.rmMaxInFlight, fsState.rmInFlight);
        try {
          await sleep(fsState.rmDelayMs);
          return await actual.rm(...args);
        } finally {
          fsState.rmInFlight -= 1;
        }
      }
      return actual.rm(...args);
    }),
    mkdir: vi.fn(async (...args: Parameters<typeof actual.mkdir>) => {
      const p = String(args[0]);
      if (fsState.mkdirDelayMs > 0 && p.includes("happier-v2-plugins")) {
        fsState.mkdirInFlight += 1;
        fsState.mkdirMaxInFlight = Math.max(fsState.mkdirMaxInFlight, fsState.mkdirInFlight);
        try {
          await sleep(fsState.mkdirDelayMs);
          return await actual.mkdir(...args);
        } finally {
          fsState.mkdirInFlight -= 1;
        }
      }
      return actual.mkdir(...args);
    }),
  };
});

import {
  ensureOpenCodeRequestAuthPluginAssets,
  resolveOpenCodeConnectedConfigHomeDir,
  resolveOpenCodeRequestAuthPluginDir,
  resolveOpenCodeRequestAuthPluginPath,
  retireCompetingOpenCodeAuthAssets,
} from "./assets.js";

const tempDirs: string[] = [];
afterEach(async () => {
  fsState.reset();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("W12 OpenCode request-auth assets parallel cost contract", () => {
  it("overlaps competing asset retirement and multi-provider plugin asset generation while preserving deterministic output order", async () => {
    const root = await mkdtemp(join(tmpdir(), "w87-opencode-assets-"));
    tempDirs.push(root);
    const configHome = resolveOpenCodeConnectedConfigHomeDir(root);
    const pluginDir = resolveOpenCodeRequestAuthPluginDir(configHome);
    await mkdir(pluginDir, { recursive: true });
    await mkdir(join(root, "broker"), { recursive: true });
    await mkdir(join(configHome, "happier-v2-plugins"), { recursive: true });
    await writeFile(join(pluginDir, "happier-broker-openai.js"), "old");
    await writeFile(join(pluginDir, "happier-broker-anthropic.js"), "old");

    fsState.reset();
    fsState.rmDelayMs = 25;
    await retireCompetingOpenCodeAuthAssets(root, configHome);
    expect(fsState.rmMaxInFlight).toBeGreaterThanOrEqual(3);

    fsState.reset();
    fsState.mkdirDelayMs = 25;
    const written = await ensureOpenCodeRequestAuthPluginAssets(configHome, {
      openai: "openai-purpose" as never,
      anthropic: "anthropic-purpose" as never,
    });
    expect(fsState.mkdirMaxInFlight).toBe(2);
    expect(written).toEqual([
      resolveOpenCodeRequestAuthPluginPath(configHome, "anthropic"),
      resolveOpenCodeRequestAuthPluginPath(configHome, "openai"),
    ]);
  });
});
