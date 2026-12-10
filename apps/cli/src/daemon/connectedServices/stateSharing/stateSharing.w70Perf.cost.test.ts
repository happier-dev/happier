import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectedServiceStateSharingDescriptor } from "@/agent/catalog/types";

const fsMetrics = vi.hoisted(() => ({
  readdirPaths: [] as string[],
  inFlightCopy: 0,
  maxInFlightCopy: 0,
  inFlightLstat: 0,
  maxInFlightLstat: 0,
  delayCopyMs: 0,
  delayLstatMs: 0,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readdir: (async (...args: Parameters<typeof actual.readdir>) => {
      fsMetrics.readdirPaths.push(resolve(String(args[0])));
      return await (actual.readdir as (...a: unknown[]) => Promise<unknown>)(...args);
    }) as typeof actual.readdir,
    copyFile: (async (...args: Parameters<typeof actual.copyFile>) => {
      fsMetrics.inFlightCopy += 1;
      fsMetrics.maxInFlightCopy = Math.max(fsMetrics.maxInFlightCopy, fsMetrics.inFlightCopy);
      try {
        if (fsMetrics.delayCopyMs > 0) {
          await new Promise((r) => setTimeout(r, fsMetrics.delayCopyMs));
        }
        return await actual.copyFile(...args);
      } finally {
        fsMetrics.inFlightCopy -= 1;
      }
    }) as typeof actual.copyFile,
    lstat: (async (...args: Parameters<typeof actual.lstat>) => {
      fsMetrics.inFlightLstat += 1;
      fsMetrics.maxInFlightLstat = Math.max(fsMetrics.maxInFlightLstat, fsMetrics.inFlightLstat);
      try {
        if (fsMetrics.delayLstatMs > 0) {
          await new Promise((r) => setTimeout(r, fsMetrics.delayLstatMs));
        }
        return await actual.lstat(...args);
      } finally {
        fsMetrics.inFlightLstat -= 1;
      }
    }) as typeof actual.lstat,
  };
});

import {
  copyConnectedServiceHomeEntry,
  removeLinkedConnectedServiceHomeEntries,
} from "./connectedServiceHomeEntrySync";
import { applyConnectedServiceStateSharingDescriptor } from "./applyConnectedServiceStateSharingDescriptor";

describe("connected-service state sharing W70 cost contracts", () => {
  beforeEach(() => {
    fsMetrics.readdirPaths.length = 0;
    fsMetrics.inFlightCopy = 0;
    fsMetrics.maxInFlightCopy = 0;
    fsMetrics.inFlightLstat = 0;
    fsMetrics.maxInFlightLstat = 0;
    fsMetrics.delayCopyMs = 0;
    fsMetrics.delayLstatMs = 0;
  });

  it("scans targetRoot at most once for displaced directories across N shared state entries", async () => {
    const root = await mkdtemp(join(tmpdir(), "w70-state-sharing-readdir-"));
    const sourceRoot = join(root, "source");
    const targetRoot = join(root, "target");
    try {
      await mkdir(sourceRoot, { recursive: true });
      await mkdir(targetRoot, { recursive: true });
      const entryNames = ["projects", "todos", "statsig", "debug", "history"];
      await Promise.all(entryNames.map((name) => mkdir(join(sourceRoot, name), { recursive: true })));

      const descriptor: ConnectedServiceStateSharingDescriptor = {
        providerId: "claude",
        providerSupportStatus: "supported",
        config: { supported: true, modes: ["linked", "copied", "isolated"], entries: [] },
        state: {
          supported: true,
          modes: ["shared", "isolated"],
          entries: entryNames.map((path) => ({ path, mode: "linked" as const })),
          symlinkUnavailableDegradePolicy: "degrade_to_isolated",
        },
        authIsolation: { mode: "materialized_home", secretEntries: [] },
      };

      fsMetrics.readdirPaths.length = 0;
      await applyConnectedServiceStateSharingDescriptor({
        descriptor,
        nativeSourceContext: { sourceRoot, sourceEnv: {} },
        target: { targetMaterializedRoot: targetRoot, targetMaterializedEnv: {} },
        configMode: "isolated",
        requestedStateMode: "shared",
        effectiveStateMode: "shared",
        cwd: root,
      });

      const resolvedTarget = resolve(targetRoot);
      const targetRootReads = fsMetrics.readdirPaths.filter((p) => p === resolvedTarget).length;
      expect(targetRootReads).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("overlaps sibling file copies in copyConnectedServiceHomeEntry and symlink checks in removeLinkedConnectedServiceHomeEntries", async () => {
    const root = await mkdtemp(join(tmpdir(), "w70-home-entry-sync-"));
    const srcDir = join(root, "src");
    const dstDir = join(root, "dst");
    const linksDir = join(root, "links");
    try {
      await mkdir(srcDir, { recursive: true });
      await mkdir(linksDir, { recursive: true });
      const names = ["a.txt", "b.txt", "c.txt", "d.txt"];
      await Promise.all(names.map((n) => writeFile(join(srcDir, n), `content-${n}`)));
      await Promise.all(names.map((n) => symlink(join(srcDir, n), join(linksDir, n))));

      fsMetrics.delayCopyMs = 20;
      fsMetrics.maxInFlightCopy = 0;
      await copyConnectedServiceHomeEntry(srcDir, dstDir);
      expect(fsMetrics.maxInFlightCopy).toBeGreaterThan(1);

      fsMetrics.delayCopyMs = 0;
      fsMetrics.delayLstatMs = 20;
      fsMetrics.maxInFlightLstat = 0;
      await removeLinkedConnectedServiceHomeEntries(linksDir, names);
      expect(fsMetrics.maxInFlightLstat).toBeGreaterThan(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
