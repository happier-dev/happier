import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ExecutionRunHostBridge } from "@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge";
import { configuration } from "@/configuration";

describe("W55-A H3.2 ExecutionRunHostBridge Settled Handle Eviction", () => {
  const tempDirs: string[] = [];
  const origHappyHomeDir = configuration.happyHomeDir;
  const origSecretKeyFile = configuration.deviceLocalSecretKeyFile;

  afterEach(() => {
    (configuration as unknown as { happyHomeDir: string }).happyHomeDir = origHappyHomeDir;
    (configuration as unknown as { deviceLocalSecretKeyFile: string }).deviceLocalSecretKeyFile = origSecretKeyFile;
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it("H3.2: evicts transient live host closures and credentials from settled ExecutionRunHostBridge.runs entries while retaining persisted state", async () => {
    const dir = mkdtempSync(join(tmpdir(), "w55a-exec-run-"));
    tempDirs.push(dir);
    (configuration as unknown as { happyHomeDir: string }).happyHomeDir = dir;
    (configuration as unknown as { deviceLocalSecretKeyFile: string }).deviceLocalSecretKeyFile = join(dir, "device-key.json");

    const bridge = new ExecutionRunHostBridge({
      parentProvider: "claude",
      cwd: dir,
      sendAcp: async () => {},
    });

    try {
      const internals = bridge as unknown as {
        runs: Map<string, Record<string, unknown>>;
        finishRun: (
          runId: string,
          next: Record<string, unknown>,
          toolResult: { output: unknown; isError?: boolean },
        ) => Promise<void>;
      };

      const runId = "run_w55a_settle_1";
      const scope = { accountId: "account_w55a", machineId: "machine_w55a" };
      internals.runs.set(runId, {
        runId,
        callId: "call_w55a_1",
        sidechainId: "side_w55a_1",
        sessionId: "sess_w55a_1",
        depth: 1,
        intent: "delegate",
        backendTarget: { kind: "builtInAgent", agentId: "claude" },
        backendId: "claude",
        instructions: "Run task",
        permissionMode: "read_only",
        retentionPolicy: "ephemeral",
        runClass: "bounded",
        ioMode: "request_response",
        status: "running",
        startedAtMs: 1_000,
        resumeHandle: null,
        runtimeSettings: { accountSettings: { huge: "X".repeat(65_536) } },
        scmComparisonOperations: { readDiff: () => "live-closure" },
        executionAuthorization: { token: "secret-auth-token", expiresAtMs: 999_999 },
        projectSetup: { scope, context: { signal: new AbortController().signal }, refresh: async () => {}, decide: async () => {},
          snapshot: () => ({ operationId: runId, state: "succeeded" }) },
        actionInvocation: { caller: { kind: "host" }, surface: "rpc", authority: "present_user" },
        launch: {
          cwd: dir,
          connectedServicesRegistration: { runKey: runId, materializationKey: "mat-1" },
          connectedServicesSelectionAgent: { agentId: "claude", closure: () => "pinned" },
        },
      });

      await internals.finishRun(
        runId,
        { status: "succeeded", finishedAtMs: 2_000, summary: "Done" },
        { output: { status: "succeeded", summary: "Done" } },
      );

      const settled = internals.runs.get(runId);
      expect(settled?.status).toBe("succeeded");
      expect(settled?.runtimeSettings).toBeUndefined();
      expect(settled?.scmComparisonOperations).toBeUndefined();
      expect(settled?.executionAuthorization).toBeUndefined();
      // The result stays for whoever waits for this operation: plain data, no signal, review or listener.
      expect(settled?.projectSetup).toStrictEqual({ scope, settled: { operationId: runId, state: "succeeded" } });
      expect(settled?.actionInvocation).toBeUndefined();
      expect((settled?.launch as Record<string, unknown> | undefined)?.connectedServicesRegistration).toBeUndefined();
      expect((settled?.launch as Record<string, unknown> | undefined)?.connectedServicesSelectionAgent).toBeUndefined();
      expect((settled?.launch as Record<string, unknown> | undefined)?.cwd).toBe(dir);
    } finally {
      await bridge.dispose();
    }
  });

});
