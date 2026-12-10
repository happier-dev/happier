import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createScmBackendRegistry } from "@/scm/registry";
import { localWorkspaceSource } from "@/workspaces/source/localWorkspaceSource";
import { runWithWorkspaceSource } from "@/workspaces/source/workspaceSource";
import { listWorkspaceExportFallbackEntries } from "./workspaceExportFallbackEntries";
import { resolveWorkspaceReplicationSourceInputsWithScmWorkspace } from "./workspaceTransferResolution";

const tempRoots: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

describe("workspace export fallback and transfer selection concurrency contracts", () => {
  afterEach(async () => {
    await Promise.all(tempRoots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it("walks sibling directories concurrently within a bounded pool and returns deterministic sorted paths", async () => {
    const dirCount = 48;
    let inFlight = 0;
    let peakInFlight = 0;
    const tree = new Map<string, Array<{ name: string; isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }>>();
    const makeDirent = (name: string, kind: "dir" | "file" | "symlink" | "other") => ({
      name,
      isDirectory: () => kind === "dir",
      isFile: () => kind === "file",
      isSymbolicLink: () => kind === "symlink",
    });

    const rootEntries = [];
    for (let i = dirCount - 1; i >= 0; i -= 1) {
      const dirName = `dir-${String(i).padStart(2, "0")}`;
      rootEntries.push(makeDirent(dirName, "dir"));
      tree.set(`/fake-root/${dirName}`, [
        makeDirent("b.ts", "file"),
        makeDirent("a.ts", "file"),
        makeDirent("link-to-dir", "symlink"),
        ...(i === 0 ? [makeDirent("sock", "other")] : []),
      ]);
    }
    rootEntries.push(makeDirent("top-link", "symlink"));
    tree.set("/fake-root", rootEntries);

    const result = await listWorkspaceExportFallbackEntries({
      root: "/fake-root",
      readDirectory: async (directory) => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        // Jitter completion order so out-of-order resolution is exercised.
        const match = /dir-(\d+)$/.exec(directory);
        const delayMs = match ? (dirCount - Number(match[1])) % 7 : 1;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        inFlight -= 1;
        return tree.get(directory) ?? [];
      },
    });

    // Bounded concurrency contract: must overlap sibling readdirs without unbounded fan-out.
    expect(peakInFlight).toBeGreaterThan(1);
    expect(peakInFlight).toBeLessThanOrEqual(32);

    // Deterministic sorted order + symlink safety (link-to-dir is never traversed).
    expect(result.entries).toHaveLength(dirCount * 3 + 1);
    const paths = result.entries.map((e) => e.relativePath);
    const expectedSorted = [...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(paths).toEqual(expectedSorted);
    expect(result.unsupportedFilePaths).toEqual(["dir-00/sock"]);
  });

  it("ignores EACCES/EPERM/ENOENT directories and fails fast on non-ignorable errors", async () => {
    const result = await listWorkspaceExportFallbackEntries({
      root: "/fake-root",
      readDirectory: async (directory) => {
        if (directory === "/fake-root") {
          return [
            { name: "denied", isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false },
            { name: "ok.txt", isDirectory: () => false, isFile: () => true, isSymbolicLink: () => false },
          ];
        }
        throw Object.assign(new Error("permission denied"), { code: "EACCES" });
      },
    });
    expect(result.entries.map((e) => e.relativePath)).toEqual(["ok.txt"]);

    await expect(listWorkspaceExportFallbackEntries({
      root: "/fake-root",
      readDirectory: async (directory) => {
        if (directory === "/fake-root") {
          return [
            { name: "broken", isDirectory: () => true, isFile: () => false, isSymbolicLink: () => false },
          ];
        }
        throw Object.assign(new Error("io failure"), { code: "EIO" });
      },
    })).rejects.toMatchObject({ code: "EIO" });
  });

  it("batches contentOnly transfer lstat checks concurrently within a bounded pool", async () => {
    const root = await makeTempDir("happier-transfer-lstat-");
    await mkdir(join(root, "src"), { recursive: true });
    for (let i = 0; i < 40; i += 1) {
      await writeFile(join(root, "src", `file-${String(i).padStart(2, "0")}.ts`), `export const n = ${i};\n`);
    }
    await symlink("file-00.ts", join(root, "src", "alias.ts"));

    let inFlightLstat = 0;
    let peakInFlightLstat = 0;
    const instrumentedSource = {
      ...localWorkspaceSource,
      lstat: async (target: string) => {
        inFlightLstat += 1;
        peakInFlightLstat = Math.max(peakInFlightLstat, inFlightLstat);
        await new Promise((resolve) => setTimeout(resolve, 2));
        try {
          return await localWorkspaceSource.lstat(target);
        } finally {
          inFlightLstat -= 1;
        }
      },
    };

    const result = await runWithWorkspaceSource(instrumentedSource, () =>
      resolveWorkspaceReplicationSourceInputsWithScmWorkspace({
        sourcePath: root,
        workspaceTransfer: { contentOnly: true, includeIgnoredMode: "exclude", ignoredIncludeGlobs: [] },
        registry: createScmBackendRegistry([]),
      }),
    );

    expect(result.selectionSource).toBe("filesystem");
    expect(result.entries).toHaveLength(41);
    expect(peakInFlightLstat).toBeGreaterThan(1);
    expect(peakInFlightLstat).toBeLessThanOrEqual(32);
  });
});
