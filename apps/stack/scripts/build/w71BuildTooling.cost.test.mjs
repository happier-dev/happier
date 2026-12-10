import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { linkDaemonSupportPayload } from "./build_daemon_artifact.mjs";
import { linkServerRuntimeSupportPayload } from "./build_server_artifact.mjs";
import { collectBuildSourceMetadata } from "./collect_build_source_metadata.mjs";
import {
  collectRuntimeBuildToolchainInputs,
  collectRuntimeComponentSourceFingerprints,
} from "./runtime_artifact_identity.mjs";
import { retainBuiltRuntimeArtifacts } from "./build_stack_artifacts.mjs";

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

test("W71 linkDaemonSupportPayload overlaps node_modules dependency symlinking", async () => {
  const root = await mkdtemp(join(tmpdir(), "w71-daemon-link-"));
  try {
    const supportDir = join(root, "support");
    const codeDir = join(root, "code");
    await mkdir(join(supportDir, "node_modules", "@scope", "pkg-a"), { recursive: true });
    await mkdir(join(supportDir, "node_modules", "@scope", "pkg-b"), { recursive: true });
    await mkdir(join(supportDir, "node_modules", "dep-1"), { recursive: true });
    await mkdir(join(supportDir, "node_modules", "dep-2"), { recursive: true });
    await mkdir(join(supportDir, "tools"), { recursive: true });
    await mkdir(join(supportDir, "native"), { recursive: true });

    let inFlight = 0;
    let maxInFlight = 0;
    await linkDaemonSupportPayload({
      codePayloadDir: codeDir,
      supportPayloadDir: supportDir,
      symlinkImpl: async (target, path, type) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await delay(20);
        inFlight -= 1;
        return symlink(target, path, type);
      },
    });
    assert.ok(maxInFlight > 1, `expected concurrent symlink calls, got maxInFlight=${maxInFlight}`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("W71 linkServerRuntimeSupportPayload overlaps disjoint support directory links", async () => {
  const root = await mkdtemp(join(tmpdir(), "w71-server-link-"));
  try {
    const supportDir = join(root, "support");
    const codeDir = join(root, "code");
    await mkdir(supportDir, { recursive: true });

    let inFlight = 0;
    let maxInFlight = 0;
    await linkServerRuntimeSupportPayload({
      codePayloadDir: codeDir,
      supportPayloadDir: supportDir,
      serverComponent: "happier-server-light",
      symlinkImpl: async (target, path, type) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await delay(20);
        inFlight -= 1;
        return symlink(target, path, type);
      },
    });
    assert.ok(maxInFlight > 1, `expected concurrent server support links, got maxInFlight=${maxInFlight}`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("W71 collectBuildSourceMetadata overlaps git rev-parse, git diff, and git ls-files", async () => {
  const root = await mkdtemp(join(tmpdir(), "w71-src-meta-"));
  try {
    let inFlight = 0;
    let maxInFlight = 0;
    const meta = await collectBuildSourceMetadata({
      rootDir: root,
      env: { HAPPIER_STACK_REPO_DIR: root },
      runCaptureImpl: async (_cmd, args) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await delay(25);
        inFlight -= 1;
        if (args.includes("rev-parse")) return "abc123\n";
        return "";
      },
    });
    assert.equal(meta.commitSha, "abc123");
    assert.equal(meta.dirtyHash, "clean");
    assert.ok(maxInFlight > 1, `expected concurrent git calls, got maxInFlight=${maxInFlight}`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("W71 collectRuntimeComponentSourceFingerprints and collectRuntimeBuildToolchainInputs overlap work", async () => {
  let fpInFlight = 0;
  let fpMax = 0;
  const fps = await collectRuntimeComponentSourceFingerprints({
    selection: { components: { web: true, server: true, daemon: true } },
    sourceMetadata: { repoDir: "/tmp/fake" },
    readRuntimeComponentSourceFingerprintImpl: async ({ component }) => {
      fpInFlight += 1;
      fpMax = Math.max(fpMax, fpInFlight);
      await delay(25);
      fpInFlight -= 1;
      return `fp-${component}`;
    },
  });
  assert.deepEqual(fps, { web: "fp-web", server: "fp-server", daemon: "fp-daemon" });
  assert.ok(fpMax > 1, `expected concurrent component fingerprints, got fpMax=${fpMax}`);

  let tcInFlight = 0;
  let tcMax = 0;
  const tc = await collectRuntimeBuildToolchainInputs({
    selection: { components: { web: true, server: true, daemon: true } },
    env: {},
    resolveBunCommandImpl: () => "bun",
    resolvePnpmCommandImpl: () => ({ cmd: "pnpm", args: [] }),
    runCaptureImpl: async (cmd) => {
      tcInFlight += 1;
      tcMax = Math.max(tcMax, tcInFlight);
      await delay(25);
      tcInFlight -= 1;
      return cmd === "bun" ? "1.2.3\n" : "10.0.0\n";
    },
    nodeVersion: "v24.0.0",
  });
  assert.deepEqual(tc.daemon, ["node=v24.0.0", "bun=1.2.3", "pnpm=10.0.0"]);
  assert.ok(tcMax > 1, `expected concurrent bun+pnpm version probes, got tcMax=${tcMax}`);
});

test("W71 retainBuiltRuntimeArtifacts overlaps pruning across disjoint components", async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  await retainBuiltRuntimeArtifacts({
    stackBaseDir: "/tmp/fake-stack",
    artifacts: {
      web: { manifest: { component: "web" } },
      server: { manifest: { component: "server", supportComponent: "server-support", supportArtifactFingerprint: "s1" } },
      daemon: { manifest: { component: "daemon", supportComponent: "daemon-support", supportArtifactFingerprint: "d1" } },
    },
    env: {},
    retentionPolicy: { artifactKeepCount: 2, runtimeSnapshotKeepCount: 2 },
    pruneComponentArtifactsImpl: async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await delay(25);
      inFlight -= 1;
    },
  });
  assert.ok(maxInFlight > 1, `expected concurrent component pruning, got maxInFlight=${maxInFlight}`);
});
