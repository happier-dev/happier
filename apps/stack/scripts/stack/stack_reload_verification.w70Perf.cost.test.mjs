// @happier-test-preparation source-condition
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { verifyStartedStack } from "./stack_reload_verification.mjs";

function makeReadyInfo(serverUrl) {
  return {
    urls: { canonicalServerUrl: serverUrl },
    runtime: {
      mode: "source-snapshot",
      running: true,
      valid: true,
      health: { status: "healthy", issues: [] },
      components: { server: { running: true }, daemon: { running: true, status: "running" } },
      daemonEntry: { selected: "/source/cli/src/index.mjs", loaded: "/source/cli/src/index.mjs" },
      sourceRuntimeIdentities: {
        server: { selected: "server-new", loaded: "server-new" },
        daemon: { selected: "daemon-new", loaded: "daemon-new" },
      },
      managedCli: { status: "absent", binaryPath: null },
    },
  };
}

test("verifyStartedStack overlaps auth status CLI probe with probeKeyLogin HTTP probe and preserves auth error precedence", { timeout: 45_000 }, async () => {
  let signInSawAuthInFlight = false;
  let authInFlight = false;
  let releaseAuth;
  const authGate = new Promise((resolve) => { releaseAuth = resolve; });
  let releaseSignIn;
  const signInArrived = new Promise((resolve) => { releaseSignIn = resolve; });

  const server = createServer((req, res) => {
    if (req.url === "/v1/auth/challenge") {
      signInSawAuthInFlight = authInFlight;
      releaseSignIn();
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const serverUrl = `http://127.0.0.1:${port}`;

  try {
    const startedAt = Date.now();
    const verdict = await verifyStartedStack({
      rootDir: process.cwd(),
      stackName: "w70-overlap",
      info: makeReadyInfo(serverUrl),
      beforeManagedCli: { status: "absent", binaryPath: null },
      start: { ok: true },
      startedAt,
      run: async (_exec, args) => {
        if (args.includes("auth") && args.includes("status")) {
          authInFlight = true;
          try {
            // Wait up to 300ms for signIn HTTP probe to arrive concurrently.
            await Promise.race([signInArrived, new Promise((r) => setTimeout(r, 300))]);
            releaseAuth?.();
            return {
              ok: true,
              out: JSON.stringify({ kind: "auth_status", ok: true, data: { authenticated: true, machineId: "m1" } }),
            };
          } finally {
            authInFlight = false;
          }
        }
        return { ok: false, out: JSON.stringify({ kind: "actions_invoke", ok: false, error: { code: "agent_cli_not_ready" } }) };
      },
    });
    await authGate;
    assert.equal(signInSawAuthInFlight, true, "probeKeyLogin must overlap in flight with auth status CLI probe");
    assert.equal(verdict.status, "NOT_READY");
    assert.equal(verdict.check, "agent");

    // Verify error precedence: if auth throws while signIn also fails, verdict reports check: "auth".
    const authErrorVerdict = await verifyStartedStack({
      rootDir: process.cwd(),
      stackName: "w70-overlap-err",
      info: makeReadyInfo("http://127.0.0.1:1"),
      beforeManagedCli: { status: "absent", binaryPath: null },
      start: { ok: true },
      startedAt: Date.now(),
      run: async () => {
        throw new Error("auth_probe_boom");
      },
    });
    assert.equal(authErrorVerdict.status, "NOT_READY");
    assert.equal(authErrorVerdict.check, "auth");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
