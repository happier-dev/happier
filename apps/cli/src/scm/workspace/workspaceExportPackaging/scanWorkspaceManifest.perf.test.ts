import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createScmBackendRegistry } from "@/scm/registry";
import { localWorkspaceSource } from "@/workspaces/source/localWorkspaceSource";
import { runWithWorkspaceSource } from "@/workspaces/source/workspaceSource";
import { scanWorkspaceManifest } from "./scanWorkspaceManifest";

const tempRoots: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

describe("scanWorkspaceManifest cost contract", () => {
  afterEach(async () => {
    await Promise.all(tempRoots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it("reads sibling directories concurrently and skips redundant lstat for directories and symlinks", async () => {
    const root = await makeTempDir("happier-manifest-perf-");
    const dirCount = 24;
    for (let i = 0; i < dirCount; i += 1) {
      const dir = join(root, `pkg-${String(i).padStart(2, "0")}`);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "index.ts"), `export const v = ${i};\n`);
    }
    await symlink("pkg-00/index.ts", join(root, "entry-link"));

    let inFlightReaddir = 0;
    let peakInFlightReaddir = 0;
    const lstatedPaths: string[] = [];
    const instrumentedSource = {
      ...localWorkspaceSource,
      readdir: async (target: string) => {
        inFlightReaddir += 1;
        peakInFlightReaddir = Math.max(peakInFlightReaddir, inFlightReaddir);
        await new Promise((resolve) => setTimeout(resolve, 2));
        try {
          return await localWorkspaceSource.readdir(target);
        } finally {
          inFlightReaddir -= 1;
        }
      },
      lstat: async (target: string) => {
        lstatedPaths.push(target);
        return await localWorkspaceSource.lstat(target);
      },
    };

    const manifest = await runWithWorkspaceSource(instrumentedSource, () =>
      scanWorkspaceManifest({
        workspaceRoot: root,
        scmRegistry: createScmBackendRegistry([]),
        resolveCachedFileDigest: () => "sha256:0000000000000000000000000000000000000000000000000000000000000000",
      }),
    );

    // 24 dirs + 24 files + 1 symlink = 49 manifest entries
    expect(manifest.entries).toHaveLength(dirCount * 2 + 1);
    // Sibling directories must be scanned concurrently within a bounded pool.
    expect(peakInFlightReaddir).toBeGreaterThan(1);
    expect(peakInFlightReaddir).toBeLessThanOrEqual(32);
    // Dirent already knows directories and symlinks: lstat only regular files (24, not 49).
    expect(lstatedPaths).toHaveLength(dirCount);
  });
});
