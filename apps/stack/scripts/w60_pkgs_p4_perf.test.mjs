import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import test from "node:test";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { resolveStackComponentRuntime } from "./stack/stack_info_snapshot.mjs";
import { precompressUiWebAssets } from "./build/precompress_ui_web_assets.mjs";
import { createDoctorWorkspaceFixture, doctorEnv, runNode } from "./testkit/doctor_testkit.mjs";
import { resolvePreferredStackDaemonStatePaths } from "./utils/auth/credentials_paths.mjs";

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test("resolveStackComponentRuntime checks multiple listener PIDs concurrently instead of serially", async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const pids = [1001, 1002, 1003, 1004, 1005, 1006];

  const result = await resolveStackComponentRuntime({
    port: 43210,
    recordedPid: 9999,
    runtimePidAlive: false,
    stackName: "test-stack",
    envPath: "/tmp/env",
    cliHomeDir: "/tmp/cli",
    listListenPidsWithStatusImpl: async () => ({ status: "ok", supported: true, pids }),
    isTcpPortListeningImpl: async () => true,
    isPidOwnedByStackImpl: async (pid) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await delay(25);
      inFlight -= 1;
      return pid % 2 === 0;
    },
    getProcessGroupIdImpl: async () => null,
  });

  assert.deepEqual(result.ownedListenerPids, [1002, 1004, 1006]);
  assert.ok(maxInFlight >= 2, `expected concurrent listener ownership checks (maxInFlight >= 2), got ${maxInFlight}`);
});

test("doctor overlaps server health and daemon ping probes concurrently instead of running them serially", async (t) => {
  const scriptsDir = dirname(fileURLToPath(import.meta.url));
  const rootDir = dirname(scriptsDir);
  const { monoRoot, tmp } = await createDoctorWorkspaceFixture(t);

  let inFlight = 0;
  let maxInFlight = 0;
  const server = createServer(async (req, res) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await delay(120);
    inFlight -= 1;
    if (req.url === "/ping") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: "ok" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const port = server.address().port;
  const cliHomeDir = join(tmp, "observed-cli");
  const env = doctorEnv({
    monoRoot,
    extraEnv: {
      HAPPIER_STACK_STACK: "",
      HAPPIER_STACK_ENV_FILE: "",
      HAPPIER_STACK_CLI_HOME_DIR: cliHomeDir,
      HAPPIER_STACK_SERVER_PORT: String(port),
      HAPPIER_ACTIVE_SERVER_ID: "doctor-perf-fixture",
      HAPPIER_STACK_SERVE_UI: "0",
      HAPPIER_STACK_TAILSCALE_SERVE: "0",
    },
  });
  const { statePath } = resolvePreferredStackDaemonStatePaths({
    cliHomeDir,
    serverUrl: `http://127.0.0.1:${port}`,
    env,
  });
  await mkdir(dirname(statePath), { recursive: true });
  await writeFile(statePath, JSON.stringify({ pid: process.pid, httpPort: port, controlToken: "fixture-token" }));

  const res = await runNode([join(rootDir, "scripts", "doctor.mjs"), "--json"], { cwd: rootDir, env });
  assert.equal(res.code, 0, res.stderr);
  const report = JSON.parse(res.stdout);
  assert.equal(report.checks.serverHealth.ok, true);
  assert.equal(report.checks.daemon.ok, true);
  assert.ok(maxInFlight >= 2, `expected server health and daemon ping probes to overlap (maxInFlight >= 2), got ${maxInFlight}`);
});

test("precompressUiWebAssets produces exact sidecars for multiple bundles", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "w60-precompress-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const payload = `export const data = ${JSON.stringify("alpha-beta-gamma-".repeat(800))};
`;
  for (let i = 0; i < 8; i += 1) {
    await writeFile(join(dir, `chunk-${i}.js`), payload + `// ${i}
`);
  }
  const result = await precompressUiWebAssets({ dir });
  assert.equal(result.scannedFiles, 8);
  assert.equal(result.brotliFiles, 8);
  assert.equal(result.gzipFiles, 8);
});
