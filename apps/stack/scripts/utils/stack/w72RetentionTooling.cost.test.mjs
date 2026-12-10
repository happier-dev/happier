import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pruneStackRunnerLogs } from "./runner_log_retention.mjs";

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

test("pruneStackRunnerLogs overlaps candidate stat and removal operations", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "w72-logs-cost-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await Promise.all(Array.from({ length: 30 }, (_, i) => writeFile(join(root, `run.${100 + i}.log`), `line-${i}\n`)));
  const { result, maxInFlight } = await measureFsConcurrency(() =>
    pruneStackRunnerLogs({ logsDir: root, keepCount: 5, maxTotalBytes: 1024 * 1024 }),
  );
  assert.equal(result.keptPaths.length, 5);
  assert.equal(result.removedPaths.length, 25);
  assert.ok(maxInFlight >= 10, `expected concurrent FS ops in pruneStackRunnerLogs, observed maxInFlight=${maxInFlight}`);
});
