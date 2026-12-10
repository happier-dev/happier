import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { createTempFixture } from "../testkit/core/temp_fixture.mjs";
import { sanitizeStackTestRunnerEnv } from "../utils/test/test_env.mjs";

const metrics = {
  inFlight: { lstat: 0, symlink: 0, readFile: 0, cp: 0, writeFile: 0, execFile: 0 },
  maxInFlight: { lstat: 0, symlink: 0, readFile: 0, cp: 0, writeFile: 0, execFile: 0 },
  delayMs: { lstat: 0, symlink: 0, readFile: 0, cp: 0, writeFile: 0, execFile: 0 },
};

function resetMetrics(delays = {}) {
  for (const key of Object.keys(metrics.inFlight)) {
    metrics.inFlight[key] = 0;
    metrics.maxInFlight[key] = 0;
    metrics.delayMs[key] = delays[key] ?? 0;
  }
}

globalThis.__w70FsWrap = (kind, fn) => async (...args) => {
  metrics.inFlight[kind] += 1;
  metrics.maxInFlight[kind] = Math.max(metrics.maxInFlight[kind], metrics.inFlight[kind]);
  try {
    if (metrics.delayMs[kind] > 0) {
      await new Promise((r) => setTimeout(r, metrics.delayMs[kind]));
    }
    return await fn(...args);
  } finally {
    metrics.inFlight[kind] -= 1;
  }
};

globalThis.__w70ExecFileWrap = (origExecFile) => {
  const wrapped = (...args) => {
    const cb = args[args.length - 1];
    metrics.inFlight.execFile += 1;
    metrics.maxInFlight.execFile = Math.max(metrics.maxInFlight.execFile, metrics.inFlight.execFile);
    const delay = metrics.delayMs.execFile;
    if (typeof cb === "function") {
      const wrappedCb = (...cbArgs) => {
        const done = () => {
          metrics.inFlight.execFile -= 1;
          cb(...cbArgs);
        };
        if (delay > 0) setTimeout(done, delay);
        else done();
      };
      return origExecFile(...args.slice(0, -1), wrappedCb);
    }
    try {
      return origExecFile(...args);
    } finally {
      metrics.inFlight.execFile -= 1;
    }
  };
  Object.setPrototypeOf(wrapped, Object.getPrototypeOf(origExecFile));
  const origCustom = origExecFile[promisify.custom];
  if (typeof origCustom === "function") {
    wrapped[promisify.custom] = async (...pArgs) => {
      metrics.inFlight.execFile += 1;
      metrics.maxInFlight.execFile = Math.max(metrics.maxInFlight.execFile, metrics.inFlight.execFile);
      try {
        if (metrics.delayMs.execFile > 0) await new Promise((r) => setTimeout(r, metrics.delayMs.execFile));
        return await origCustom(...pArgs);
      } finally {
        metrics.inFlight.execFile -= 1;
      }
    };
  }
  return wrapped;
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "node:fs/promises" && context.parentURL && !context.parentURL.includes("w70-fs-proxy")) {
      return { url: "data:text/javascript;w70-fs-proxy," + encodeURIComponent(`
        import * as real from "node:fs/promises";
        export * from "node:fs/promises";
        export const lstat = globalThis.__w70FsWrap("lstat", real.lstat);
        export const symlink = globalThis.__w70FsWrap("symlink", real.symlink);
        export const readFile = globalThis.__w70FsWrap("readFile", real.readFile);
        export const cp = globalThis.__w70FsWrap("cp", real.cp);
        export const writeFile = globalThis.__w70FsWrap("writeFile", real.writeFile);
        export default { ...real, lstat, symlink, readFile, cp, writeFile };
      `), shortCircuit: true };
    }
    if (specifier === "node:child_process" && context.parentURL && !context.parentURL.includes("w70-cp-proxy")) {
      return { url: "data:text/javascript;w70-cp-proxy," + encodeURIComponent(`
        import * as real from "node:child_process";
        export * from "node:child_process";
        export const execFile = globalThis.__w70ExecFileWrap(real.execFile);
        export default { ...real, execFile };
      `), shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { createDependencyGeneration, flipDependencyGeneration, retargetGenerationWorkspaceLinks } = await import("../utils/proc/dependency_generations.mjs");
const { prepareDependencyConsumersForRefresh } = await import("../utils/proc/dependency_consumers.mjs");
const { recordSourceTreeBases } = await import("./source_revision_tree.mjs");
const { resolveSourceRevisionIdentity } = await import("./source_revision.mjs");
const { publishRuntimeSnapshot } = await import("./activate_runtime_snapshot.mjs");
const { writeArtifactManifest } = await import("../runtime/shared/artifact_manifest.mjs");
const { resolveStackComponentArtifactDir } = await import("../runtime/shared/runtime_paths.mjs");

test("dependency_generations overlaps symlink/lstat operations in create, retarget, and flip", { timeout: 15_000 }, async (t) => {
  const fixture = await createTempFixture(t, { prefix: "w70-depgen-" });
  const repo = fixture.path("repo");
  await mkdir(join(repo, "packages/a/src"), { recursive: true });
  await mkdir(join(repo, "packages/b/src"), { recursive: true });
  await mkdir(join(repo, "packages/c/src"), { recursive: true });
  await writeFile(join(repo, "package.json"), JSON.stringify({ private: true, workspaces: ["packages/*"] }));
  await writeFile(join(repo, "pnpm-workspace.yaml"), "packages:\n  - packages/*\n");
  for (const name of ["a", "b", "c"]) {
    await writeFile(join(repo, `packages/${name}/package.json`), JSON.stringify({ name: `@test/${name}` }));
    await writeFile(join(repo, `packages/${name}/README.md`), name);
  }

  resetMetrics({ symlink: 15 });
  const gen = await createDependencyGeneration(repo);
  assert.ok(metrics.maxInFlight.symlink > 1, `createDependencyGeneration expected concurrent symlinks, got maxInFlight=${metrics.maxInFlight.symlink}`);

  // Populate mock installed node_modules in generation for retarget + flip
  await mkdir(join(gen.genRoot, "node_modules/@test"), { recursive: true });
  await mkdir(join(gen.genRoot, "node_modules/pkg1"), { recursive: true });
  await mkdir(join(gen.genRoot, "node_modules/pkg2"), { recursive: true });
  await mkdir(join(gen.genRoot, "node_modules/pkg3"), { recursive: true });
  for (const name of ["a", "b", "c"]) {
    await symlink(join(gen.genRoot, "packages", name), join(gen.genRoot, `node_modules/@test/${name}`));
    await mkdir(join(gen.genRoot, `packages/${name}/node_modules`), { recursive: true });
  }

  resetMetrics({ lstat: 15 });
  await retargetGenerationWorkspaceLinks(repo, gen);
  assert.ok(metrics.maxInFlight.lstat > 1, `retargetGenerationWorkspaceLinks expected concurrent lstat, got maxInFlight=${metrics.maxInFlight.lstat}`);

  resetMetrics({ symlink: 15 });
  await flipDependencyGeneration(repo, gen);
  assert.ok(metrics.maxInFlight.symlink > 1, `flipDependencyGeneration expected concurrent symlink flips, got maxInFlight=${metrics.maxInFlight.symlink}`);
});

test("dependency_consumers overlaps stack env reads across stack directories", { timeout: 15_000 }, async (t) => {
  const fixture = await createTempFixture(t, { prefix: "w70-depcons-" });
  const stacks = fixture.path("stacks");
  const installDir = fixture.path("repo");
  await mkdir(join(installDir, "node_modules"), { recursive: true });
  await writeFile(join(installDir, "package.json"), "{\"private\":true}");
  for (const name of ["s1", "s2", "s3", "s4"]) {
    await mkdir(join(stacks, name), { recursive: true });
    await writeFile(join(stacks, name, "env"), `HAPPIER_STACK_REPO_DIR=${installDir}\n`);
  }
  const env = {
    ...sanitizeStackTestRunnerEnv(process.env, { isolatedStackRoot: fixture.root }),
    HAPPIER_STACK_STORAGE_DIR: stacks,
    HAPPIER_STACK_HOME_DIR: fixture.path("home"),
    HAPPIER_STACK_ENV_FILE: "",
    HAPPIER_STACK_STACK: "",
  };
  resetMetrics({ readFile: 20 });
  const res = await prepareDependencyConsumersForRefresh({ installDir, env });
  assert.deepEqual(res.stacksNeedingRestart, []);
  assert.ok(metrics.maxInFlight.readFile > 1, `prepareDependencyConsumersForRefresh expected concurrent env reads, got maxInFlight=${metrics.maxInFlight.readFile}`);
});

test("source_revision_tree and source_revision overlap base writes and directory overlay git queries", { timeout: 15_000 }, async (t) => {
  const fixture = await createTempFixture(t, { prefix: "w70-rev-" });
  const treesRoot = fixture.path("trees");
  resetMetrics({ writeFile: 20 });
  await recordSourceTreeBases({ treesRoot, bases: ["a".repeat(40), "b".repeat(40), "c".repeat(40)] });
  assert.ok(metrics.maxInFlight.writeFile > 1, `recordSourceTreeBases expected concurrent writes, got maxInFlight=${metrics.maxInFlight.writeFile}`);

  const repo = fixture.path("git-repo");
  await mkdir(join(repo, "dir1"), { recursive: true });
  await mkdir(join(repo, "dir2"), { recursive: true });
  await writeFile(join(repo, "dir1/a.txt"), "a");
  await writeFile(join(repo, "dir2/b.txt"), "b");
  execFileSync("git", ["init", "-q", repo]);
  execFileSync("git", ["-C", repo, "config", "user.email", "test@example.com"]);
  execFileSync("git", ["-C", repo, "config", "user.name", "Test"]);
  execFileSync("git", ["-C", repo, "add", "."]);
  execFileSync("git", ["-C", repo, "commit", "-q", "-m", "init"]);

  resetMetrics({ execFile: 20 });
  const identity = await resolveSourceRevisionIdentity({ repoDir: repo, rev: "HEAD", overlay: ["dir1", "dir2"] });
  assert.equal(Object.keys(identity.overlay).length, 2);
  assert.ok(metrics.maxInFlight.execFile > 1, `resolveSourceRevisionIdentity expected concurrent git queries, got maxInFlight=${metrics.maxInFlight.execFile}`);
});

test("activate_runtime_snapshot overlaps component materialization across disjoint runtime components", { timeout: 15_000 }, async (t) => {
  const fixture = await createTempFixture(t, { prefix: "w70-snapshot-" });
  const stackBaseDir = fixture.path("stack");
  const target = { platform: process.platform, arch: process.arch };
  const mkArt = async (component, fp, entrypoint, files) => {
    const artifactDir = resolveStackComponentArtifactDir({ stackBaseDir, component, fingerprint: fp });
    const payloadDir = join(artifactDir, "payload");
    await mkdir(payloadDir, { recursive: true });
    for (const [rel, body] of Object.entries(files)) {
      const full = join(payloadDir, rel);
      await mkdir(join(full, ".."), { recursive: true });
      await writeFile(full, body);
    }
    const manifest = { version: 1, component, artifactFingerprint: fp, sourceFingerprint: "fp-w70", entrypoint, target };
    const manifestPath = await writeArtifactManifest({ artifactDir, manifest });
    return { artifactDir, payloadDir, manifestPath, manifest };
  };
  const web = await mkArt("web", "w1", "index.html", { "index.html": "<html>ok</html>" });
  const server = await mkArt("server", "s1", "happier-server", { "happier-server": "server" });
  const daemon = await mkArt("daemon", "d1", "happier", {
    happier: "daemon",
    "package-dist/index.mjs": "console.log(1);",
    "package-dist/.build-manifest.json": "{\"fingerprint\":\"0123456789abcdef\"}",
  });

  resetMetrics({ symlink: 25 });
  const published = await publishRuntimeSnapshot({
    producerStackBaseDir: stackBaseDir,
    snapshotId: "snap-w70-1",
    sourceMetadata: { sourceFingerprint: "fp-w70", builtAt: new Date().toISOString() },
    artifacts: { web, server, daemon },
    pruneAfterPublish: false,
  });
  assert.equal(published.reused, false);
  assert.ok(metrics.maxInFlight.symlink > 1, `publishRuntimeSnapshot expected concurrent component materialization, got maxInFlight=${metrics.maxInFlight.symlink}`);
});
