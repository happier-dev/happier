import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  mountInstalledNodeModules,
  unmountInstalledNodeModules,
} from "./buildInputConvergence.mjs";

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

test("mountInstalledNodeModules and unmountInstalledNodeModules overlap directory-entry FS operations", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "w72-nm-cost-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const srcNm = join(root, "src_nm");
  const dstNm = join(root, "dst_nm");
  await mkdir(srcNm, { recursive: true });
  await Promise.all(Array.from({ length: 40 }, (_, i) => mkdir(join(srcNm, `pkg-${i}`))));

  const mounted = await measureFsConcurrency(() => mountInstalledNodeModules({ sourceModules: srcNm, targetModules: dstNm }));
  assert.ok(mounted.maxInFlight > 1, `expected concurrent FS ops in mountInstalledNodeModules, observed maxInFlight=${mounted.maxInFlight}`);

  const unmounted = await measureFsConcurrency(() => unmountInstalledNodeModules({ sourceModules: srcNm, targetModules: dstNm }));
  assert.ok(unmounted.maxInFlight > 1, `expected concurrent FS ops in unmountInstalledNodeModules, observed maxInFlight=${unmounted.maxInFlight}`);
});
