import assert from "node:assert/strict";
import test from "node:test";
import Module from "node:module";
import { mkdtemp, mkdir, writeFile, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

test("W76 RED->GREEN: createScpReadyPayloadArchive.ts lazily loads tar (0 eager resolves) and builds valid archive concurrently", async () => {
  const hits: string[] = [];
  const hook = Module.registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context);
      if (resolved.url.includes("/tar/") || resolved.url.includes("/minizlib/")) hits.push(resolved.url);
      return resolved;
    },
  });
  let mod: typeof import("./createScpReadyPayloadArchive.js");
  try {
    mod = await import(pathToFileURL(resolve(process.cwd(), "packages/cli-common/src/systemTasks/kinds/createScpReadyPayloadArchive.ts")).href);
  } finally {
    hook.deregister();
  }
  assert.equal(hits.length, 0, `expected 0 eager tar resolves on import, observed ${hits.length}`);

  const src = await readFile(resolve(process.cwd(), "packages/cli-common/src/systemTasks/kinds/createScpReadyPayloadArchive.ts"), "utf8");
  const listIdx = src.indexOf("async function listPayloadEntries");
  const listEnd = src.indexOf("export async function createScpReadyPayloadArchive", listIdx);
  assert.ok(src.slice(listIdx, listEnd).includes("Promise.all"), "listPayloadEntries must traverse directory entries concurrently via Promise.all");

  // Real functional round-trip: builds valid tar.gz archive and hits cache cleanly on repeat
  const fixture = await mkdtemp(join(tmpdir(), "w76-scp-test-"));
  try {
    const payload = join(fixture, "payload");
    await mkdir(join(payload, "bin"), { recursive: true });
    await writeFile(join(payload, "bin", "run.txt"), "hello-w76\n");
    const identity = "a".repeat(64);
    const first = await mod.createScpReadyPayloadArchive(payload, identity);
    try {
      assert.match(first.sha256, /^[a-f0-9]{64}$/);
      assert.ok((await stat(join(first.archiveStageRoot, first.archiveFileName))).size > 0);
    } finally {
      await first.cleanup();
    }
    const second = await mod.createScpReadyPayloadArchive(payload, identity);
    try {
      assert.equal(second.sha256, first.sha256);
    } finally {
      await second.cleanup();
    }
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
});

test("W76 RED->GREEN: projectDuplicateRuntimePackages.ts, stageCliTargetRuntimeDependencies.ts, and runWorkspaceUnitProjects.ts parallelize FS loops", async () => {
  const dupSrc = await readFile(resolve(process.cwd(), "packages/cli-common/src/componentArtifacts/projectDuplicateRuntimePackages.ts"), "utf8");
  const rpIdx = dupSrc.indexOf("async function readPackages");
  const rpEnd = dupSrc.indexOf("async function equivalent", rpIdx);
  assert.ok(dupSrc.slice(rpIdx, rpEnd).includes("Promise.all"), "readPackages must scan node_modules concurrently via Promise.all");

  const stageSrc = await readFile(resolve(process.cwd(), "packages/cli-common/src/componentArtifacts/stageCliTargetRuntimeDependencies.ts"), "utf8");
  const vIdx = stageSrc.indexOf("async function visit");
  const vEnd = stageSrc.indexOf("await visit(", vIdx);
  assert.ok(stageSrc.slice(vIdx, vEnd).includes("Promise.all"), "stageCliTargetRuntimeDependencies visit() must scan subdirectories concurrently via Promise.all");

  const unitSrc = await readFile(resolve(process.cwd(), "scripts/testing/runWorkspaceUnitProjects.ts"), "utf8");
  const mIdx = unitSrc.indexOf("async function mergeJsonReports");
  const mEnd = unitSrc.indexOf("export async function runWorkspaceUnitProjects", mIdx);
  assert.ok(unitSrc.slice(mIdx, mEnd).includes("Promise.all"), "mergeJsonReports must read and remove report parts concurrently via Promise.all");
});
