import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const fsState = vi.hoisted(() => ({
  rmDelayMs: 0,
  rmInFlight: 0,
  rmMaxInFlight: 0,
  rmFailure: null as null | ((path: string) => { delayMs: number; error: Error } | null),
  mkdirDelayMs: 0,
  mkdirInFlight: 0,
  mkdirMaxInFlight: 0,
  reset() {
    this.rmDelayMs = 0;
    this.rmInFlight = 0;
    this.rmMaxInFlight = 0;
    this.rmFailure = null;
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
      const targetPath = String(args[0]);
      const failure = fsState.rmFailure?.(targetPath) ?? null;
      const delayMs = failure ? failure.delayMs : fsState.rmDelayMs;
      if (failure || delayMs > 0) {
        fsState.rmInFlight += 1;
        fsState.rmMaxInFlight = Math.max(fsState.rmMaxInFlight, fsState.rmInFlight);
        try {
          if (delayMs > 0) {
            await sleep(delayMs);
          }
          if (failure) {
            throw failure.error;
          }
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
  const deadline = Date.now() + 250;
  while (fsState.rmInFlight > 0 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 10));
  }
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

  it("settles every in-flight removal before rejecting when a competing asset removal fails fast", async () => {
    const root = await mkdtemp(join(tmpdir(), "w87-opencode-assets-fail-"));
    tempDirs.push(root);
    const configHome = resolveOpenCodeConnectedConfigHomeDir(root);
    const pluginDir = resolveOpenCodeRequestAuthPluginDir(configHome);
    await mkdir(pluginDir, { recursive: true });
    await mkdir(join(root, "broker"), { recursive: true });
    await mkdir(join(configHome, "happier-v2-plugins"), { recursive: true });
    await writeFile(join(pluginDir, "happier-broker-openai.js"), "old");
    await writeFile(join(pluginDir, "happier-broker-anthropic.js"), "old");

    fsState.reset();
    fsState.rmDelayMs = 45;
    fsState.rmFailure = (targetPath) => {
      if (targetPath.endsWith("/broker") || targetPath.endsWith("\\broker")) {
        return { delayMs: 5, error: new Error("injected_broker_rm_failure") };
      }
      return null;
    };

    let caughtError: unknown = null;
    let inFlightAtReject = -1;
    try {
      await retireCompetingOpenCodeAuthAssets(root, configHome);
    } catch (error) {
      caughtError = error;
      inFlightAtReject = fsState.rmInFlight;
    }

    expect(caughtError).toBeInstanceOf(Error);
    expect((caughtError as Error).message).toBe("injected_broker_rm_failure");
    expect(inFlightAtReject).toBe(0);
    expect(fsState.rmMaxInFlight).toBeGreaterThanOrEqual(3);
  });

  it("rethrows the first removal error in input order after settling all siblings", async () => {
    const root = await mkdtemp(join(tmpdir(), "w87-opencode-assets-order-"));
    tempDirs.push(root);
    const configHome = resolveOpenCodeConnectedConfigHomeDir(root);
    const pluginDir = resolveOpenCodeRequestAuthPluginDir(configHome);
    await mkdir(pluginDir, { recursive: true });
    await mkdir(join(root, "broker"), { recursive: true });
    await mkdir(join(configHome, "happier-v2-plugins"), { recursive: true });
    await writeFile(join(pluginDir, "happier-broker-openai.js"), "old");
    await writeFile(join(pluginDir, "happier-broker-anthropic.js"), "old");

    fsState.reset();
    fsState.rmDelayMs = 45;
    fsState.rmFailure = (targetPath) => {
      if (targetPath.endsWith("/broker") || targetPath.endsWith("\\broker")) {
        return { delayMs: 5, error: new Error("injected_broker_rm_failure") };
      }
      if (targetPath.endsWith("happier-broker-openai.js")) {
        return { delayMs: 20, error: new Error("injected_plugin_rm_failure") };
      }
      return null;
    };

    let caughtError: unknown = null;
    let inFlightAtReject = -1;
    try {
      await retireCompetingOpenCodeAuthAssets(root, configHome);
    } catch (error) {
      caughtError = error;
      inFlightAtReject = fsState.rmInFlight;
    }

    expect(caughtError).toBeInstanceOf(Error);
    expect((caughtError as Error).message).toBe("injected_plugin_rm_failure");
    expect(inFlightAtReject).toBe(0);
    expect(fsState.rmMaxInFlight).toBeGreaterThanOrEqual(3);
  });
});
