import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  readDevReloadWatchChangeSignature,
  readDevReloadWatchChangeSignatureAsync,
} from "../utils/dev/watchSignature.mjs";
import { recordStackRuntimeDaemonPid } from "../utils/stack/runtime_daemon_state.mjs";
import { readWorkspaceComponentDependencyGraph } from "../../../../scripts/workspaces/ensureWorkspacePackagesBuilt.mjs";
import { runLaneWorktreeCommand } from "../../../../scripts/workspaces/laneWorktree.mjs";

async function measureFsConcurrency(fn) {
  let inFlight = 0;
  let maxInFlight = 0;
  const active = new Set();
  const hook = createHook({
    init(asyncId, type) {
      if (type === "FSREQPROMISE" || type === "FSREQCALLBACK") {
        active.add(asyncId);
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
      }
    },
    after(asyncId) {
      if (active.delete(asyncId)) inFlight -= 1;
    },
    destroy(asyncId) {
      if (active.delete(asyncId)) inFlight -= 1;
    },
  });
  hook.enable();
  try {
    const result = await fn();
    return { result, maxInFlight };
  } finally {
    hook.disable();
  }
}

test("readDevReloadWatchChangeSignatureAsync overlaps directory/file FS work and matches sync output byte-for-byte", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "w74-watch-sig-cost-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dirs = Array.from({ length: 6 }, (_, d) => join(root, `pkg-${d}`));
  await Promise.all(
    dirs.map(async (dir, d) => {
      await mkdir(join(dir, "src"), { recursive: true });
      await Promise.all(
        Array.from({ length: 10 }, (_, f) =>
          writeFile(join(dir, "src", `file-${String(f).padStart(2, "0")}.ts`), `export const v_${d}_${f} = ${d * 100 + f};\n`),
        ),
      );
    }),
  );

  const syncSig = readDevReloadWatchChangeSignature(dirs);
  const { result: asyncSig, maxInFlight } = await measureFsConcurrency(() =>
    readDevReloadWatchChangeSignatureAsync(dirs),
  );
  assert.equal(asyncSig, syncSig);
  assert.ok(maxInFlight >= 8, `expected concurrent watch-signature FS ops, observed maxInFlight=${maxInFlight}`);
});

test("recordStackRuntimeDaemonPid overlaps daemon PID ownership checks while preserving order", async () => {
  const pids = [2001, 2002, 2003, 2004, 2005, 2006, 2007, 2008];
  let inFlight = 0;
  let maxInFlight = 0;
  let recordedPatch = null;
  await recordStackRuntimeDaemonPid(
    "/tmp/w74-stack/stack.runtime.json",
    2009,
    {
      isPidAliveImpl: () => true,
      isDaemonPidEligibleImpl: async (pid) => {
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise((r) => setTimeout(r, 15));
        inFlight -= 1;
        return pid % 2 === 1;
      },
      readProcessInstanceFingerprintSyncImpl: () => null,
      readStackRuntimeStateFileImpl: async () => ({
        stackName: "w74-stack",
        processes: { daemonPid: 2001, daemonPids: pids },
      }),
      recordStackRuntimeUpdateImpl: async (_path, patch) => {
        recordedPatch = patch;
      },
    },
  );
  assert.deepEqual(recordedPatch?.processes?.daemonPids, [2001, 2003, 2005, 2007, 2009]);
  assert.ok(maxInFlight >= 4, `expected concurrent daemon PID eligibility checks, observed maxInFlight=${maxInFlight}`);
});

test("readWorkspaceComponentDependencyGraph overlaps workspace package.json reads across monorepo packages", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "w74-ws-graph-cost-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "package.json"), JSON.stringify({ name: "monorepo-fixture", private: true }));
  await writeFile(join(root, "pnpm-workspace.yaml"), "packages:\n  - \"packages/*\"\n  - \"apps/*\"\n");
  await Promise.all([
    ...Array.from({ length: 30 }, async (_, i) => {
      const dir = join(root, "packages", `pkg-${String(i).padStart(2, "0")}`);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "package.json"), JSON.stringify({ name: `@fixture/pkg-${i}`, version: "1.0.0" }));
    }),
    ...["ui", "cli", "server"].map(async (appName) => {
      const appDir = join(root, "apps", appName);
      await mkdir(appDir, { recursive: true });
      await writeFile(join(appDir, "package.json"), JSON.stringify({
        name: `@fixture/${appName}`,
        version: "1.0.0",
        dependencies: { "@fixture/pkg-0": "workspace:*" },
      }));
    }),
  ]);
  const { result, maxInFlight } = await measureFsConcurrency(() =>
    readWorkspaceComponentDependencyGraph(join(root, "apps", "cli")),
  );
  assert.ok(result.packageDirsByName.size >= 33);
  assert.ok(maxInFlight >= 8, `expected concurrent workspace package.json reads, observed maxInFlight=${maxInFlight}`);
});

test("runLaneWorktreeCommand sweep overlaps worktree disk-usage measurements while preserving output", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "w74-lane-wt-cost-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const mainRepo = join(root, "main");
  await mkdir(mainRepo, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: mainRepo });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: mainRepo });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: mainRepo });
  await writeFile(join(mainRepo, "README.md"), "hi\n");
  execFileSync("git", ["add", "README.md"], { cwd: mainRepo });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: mainRepo });
  const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: mainRepo, encoding: "utf8" }).trim();
  const records = [];
  for (let i = 0; i < 8; i++) {
    const lane = `lane-${i}`;
    const wt = join(root, `.${lane}`);
    execFileSync("git", ["worktree", "add", "-q", "--detach", wt, "HEAD"], { cwd: mainRepo });
    records.push({ lane, path: wt, base: head, createdAt: new Date(Date.now() - 3600_000).toISOString() });
  }
  await writeFile(join(mainRepo, ".git", "p03-lane-worktrees.json"), JSON.stringify(records));

  let inFlight = 0;
  let maxInFlight = 0;
  const lines = [];
  await runLaneWorktreeCommand({
    args: ["sweep"],
    repo: mainRepo,
    measure: async () => {
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await new Promise((r) => setTimeout(r, 15));
      inFlight -= 1;
      return 1024;
    },
    observe: () => ({ availableBytes: 100 * 1024 * 1024 * 1024 }),
    write: (line) => lines.push(line),
  });
  assert.ok(lines.some((l) => l.includes("8 registered lane worktree(s)")));
  assert.ok(maxInFlight >= 4, `expected concurrent lane worktree measurements, observed maxInFlight=${maxInFlight}`);
});
