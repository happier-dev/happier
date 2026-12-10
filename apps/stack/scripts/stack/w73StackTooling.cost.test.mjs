import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { readRunningStackIdentityDaemons, restartStackIdentityDaemons } from "./identity_daemon_reload.mjs";
import { collectReservedStackPorts } from "./port_reservation.mjs";
import { activateRuntimeForAuthority } from "../runtime_activate.mjs";
import { collectWorkspacePackageJsonPaths } from "../utils/proc/workspace_package_manifests.mjs";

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

test("readRunningStackIdentityDaemons and restartStackIdentityDaemons overlap identity probes and restarts", async () => {
  const identities = ["id-1", "id-2", "id-3", "id-4", "id-5", "id-6"];
  const runtimeState = {
    daemon: { desiredStateByIdentity: Object.fromEntries(identities.map((id) => [id, "running"])) },
  };
  let probeInFlight = 0;
  let maxProbeInFlight = 0;
  const running = await readRunningStackIdentityDaemons(
    { runtimeState, cliHomeDir: "/tmp/w73-id/cli", stackName: "w73-test", serverUrl: "http://127.0.0.1:3010", env: {} },
    {
      checkDaemonStateImpl: async () => {
        probeInFlight += 1;
        if (probeInFlight > maxProbeInFlight) maxProbeInFlight = probeInFlight;
        await new Promise((r) => setTimeout(r, 15));
        probeInFlight -= 1;
        return { status: "running" };
      },
    },
  );
  assert.deepEqual(running, identities);
  assert.ok(maxProbeInFlight >= 4, `expected concurrent identity probes, observed maxProbeInFlight=${maxProbeInFlight}`);

  let restartInFlight = 0;
  let maxRestartInFlight = 0;
  const restarted = await restartStackIdentityDaemons(
    { stackName: "w73-test", identities },
    {
      startIdentityDaemonImpl: async () => {
        restartInFlight += 1;
        if (restartInFlight > maxRestartInFlight) maxRestartInFlight = restartInFlight;
        await new Promise((r) => setTimeout(r, 15));
        restartInFlight -= 1;
        return { ok: true, started: true };
      },
    },
  );
  assert.deepEqual(restarted, { started: identities, failures: [] });
  assert.ok(maxRestartInFlight >= 4, `expected concurrent identity restarts, observed maxRestartInFlight=${maxRestartInFlight}`);
});

test("collectReservedStackPorts overlaps stack env reads across directories", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "w73-ports-cost-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await Promise.all(
    Array.from({ length: 30 }, async (_, i) => {
      const dir = join(root, `stack-${i}`);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "env"), `HAPPIER_STACK_SERVER_PORT=${4000 + i}\n`);
    }),
  );
  const { result, maxInFlight } = await measureFsConcurrency(() =>
    collectReservedStackPorts({ env: { HAPPIER_STACK_STORAGE_DIR: root } }),
  );
  assert.equal(result.size, 30);
  assert.ok(maxInFlight >= 8, `expected concurrent env reads, observed maxInFlight=${maxInFlight}`);
});

test("activateRuntimeForAuthority overlaps source metadata collection with component artifact lookups", async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const track = async (value) => {
    inFlight += 1;
    if (inFlight > maxInFlight) maxInFlight = inFlight;
    await new Promise((r) => setTimeout(r, 20));
    inFlight -= 1;
    return value;
  };
  await activateRuntimeForAuthority({
    rootDir: "/repo",
    stackName: "dev-a",
    selectedComponents: { web: true, server: true, daemon: true },
    authority: {
      producerStackName: "dev-a",
      consumerStackName: "dev-a",
      producerStackBaseDir: "/tmp/w73-prod",
      consumerStackBaseDir: "/tmp/w73-prod",
    },
    env: { HAPPIER_STACK_STORAGE_DIR: "/tmp/w73-storage" },
    withWorkspaceBundleLockImpl: async (fn) => await fn(),
    collectBuildSourceMetadataImpl: () => track({ gitSha: "abc123", dirty: false }),
    resolveLatestComponentArtifactImpl: ({ component }) => track({
      artifactDir: `/tmp/w73-prod/artifacts/${component}`,
      manifest: { component, artifactFingerprint: `fp-${component}` },
    }),
    inspectActiveRuntimeSnapshotImpl: async () => ({ valid: false, errors: [], snapshot: null }),
    publishRuntimeSnapshotImpl: async () => ({ snapshotId: "snap-1", snapshotPath: "/tmp/w73-prod/builds/snap-1", reused: false }),
    selectRuntimeSnapshotImpl: async () => ({ snapshotId: "snap-1", snapshotPath: "/tmp/w73-prod/builds/snap-1", currentPath: "/tmp/w73-prod/runtime/current" }),
    pruneRuntimeSnapshotsImpl: async () => {},
    ensureStackRuntimeModePreferImpl: async () => {},
  });
  assert.ok(maxInFlight >= 4, `expected metadata + 3 component lookups to overlap, observed maxInFlight=${maxInFlight}`);
});

test("collectWorkspacePackageJsonPaths overlaps wildcard pattern and package.json existence checks", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "w73-ws-manifests-cost-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "pnpm-workspace.yaml"), "packages:\n  - \"packages/*\"\n  - \"plugins/*\"\n");
  await Promise.all([
    ...Array.from({ length: 20 }, async (_, i) => {
      const dir = join(root, "packages", `pkg-${i}`);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "package.json"), JSON.stringify({ name: `pkg-${i}` }));
    }),
    ...Array.from({ length: 20 }, async (_, i) => {
      const dir = join(root, "plugins", `plg-${i}`);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "package.json"), JSON.stringify({ name: `plg-${i}` }));
    }),
  ]);
  const { result, maxInFlight } = await measureFsConcurrency(() => collectWorkspacePackageJsonPaths(root));
  assert.equal(result.length, 40);
  assert.ok(maxInFlight >= 8, `expected concurrent manifest checks, observed maxInFlight=${maxInFlight}`);
});
