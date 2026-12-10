import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  createPublicAcpSessionFromAwaitableAdapter,
  type PublicAcpComposerDependencies,
} from "./createPublicAcpSession";

const dirs: string[] = [];
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "w77-acp-birth-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function writeFixtureAcpAgent(dir: string): string {
  const scriptPath = join(dir, "agent.mjs");
  writeFileSync(
    scriptPath,
    `import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";

const capturePath = process.env.CAPTURE;
const advertiseInitial = process.env.ADVERTISE_INITIAL === "1";
const log = [];

let currentModelId = "default-model";
let configOptions = [
  { id: "sandbox_tier", name: "Sandbox Tier", type: "select", currentValue: "standard",
    options: [{ value: "standard", name: "Standard" }, { value: "fast", name: "Fast" }] },
  { id: "reasoning_effort", name: "Reasoning Effort", type: "select", currentValue: "medium",
    options: [{ value: "low", name: "Low" }, { value: "medium", name: "Medium" }, { value: "high", name: "High" }] },
];

for await (const line of createInterface({ input: process.stdin })) {
  const req = JSON.parse(line);
  if (req.id === undefined) continue;
  log.push({ method: req.method, params: req.params });
  let result = {};
  if (req.method === "initialize") {
    result = {
      protocolVersion: 1,
      agentCapabilities: {
        ...(advertiseInitial ? { _meta: { initialSessionConfig: true } } : {}),
      },
    };
  } else if (req.method === "session/new") {
    const initial = req.params?._meta?.initialConfig;
    if (advertiseInitial && initial && typeof initial === "object") {
      if (typeof initial.modelId === "string") currentModelId = initial.modelId;
      if (initial.options && typeof initial.options === "object") {
        configOptions = configOptions.map((opt) => {
          const next = initial.options[opt.id];
          return typeof next === "string" ? { ...opt, currentValue: next } : opt;
        });
      }
    }
    result = {
      sessionId: "w77-session-1",
      models: {
        currentModelId,
        availableModels: [
          { modelId: "default-model", name: "Default", modelOptions: [{ id: "reasoning_effort", name: "Reasoning", type: "select", currentValue: configOptions[1].currentValue, options: configOptions[1].options }] },
          { modelId: "target-model", name: "Target", modelOptions: [{ id: "reasoning_effort", name: "Reasoning", type: "select", currentValue: configOptions[1].currentValue, options: configOptions[1].options }] },
        ],
      },
      configOptions,
    };
  } else if (req.method === "session/set_model") {
    currentModelId = req.params.modelId;
    result = {};
  } else if (req.method === "session/set_config_option") {
    configOptions = configOptions.map((opt) =>
      opt.id === req.params.configId ? { ...opt, currentValue: req.params.value } : opt,
    );
    result = { configOptions };
  } else if (req.method === "session/prompt") {
    process.stdout.write(JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "w77-session-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ready" } } },
    }) + "\\n");
    result = { stopReason: "end_turn" };
  }
  writeFileSync(capturePath, JSON.stringify({ requests: log }));
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\\n");
}
`,
  );
  return scriptPath;
}

function makeDeps(cwd: string): PublicAcpComposerDependencies {
  const controller = new AbortController();
  return {
    pluginId: "happier.agent.w77-fixture",
    agentId: "w77-custom-acp-fixture",
    signal: controller.signal,
    isCurrent: () => true,
    systemTools: { resolve: async () => { throw new Error("unused"); } },
    interactions: {
      request: async () => ({ status: "approved" }) as never,
    },
    media: {
      registerSourceRoot: async () => { throw new Error("unused"); },
    },
    models: { bind: () => ({ dispose() {} }) },
    modes: { bind: () => ({ dispose() {} }) },
    resolveHostLaunch: () => ({
      command: process.execPath,
      args: [join(cwd, "agent.mjs")],
      env: {},
      unsetEnv: [],
      timeouts: {},
    }),
  };
}

describe("ACP startup model and configuration negotiation", () => {
  it("uses negotiated ACP configuration instead of injecting synthetic session/new metadata", async () => {
    const dir = makeTempDir();
    writeFixtureAcpAgent(dir);
    const capturePath = join(dir, "capture.json");
    const adapter = {
      projectUserMessageProviderCheckpoint: async () => null,
      // A stale adapter and an advertised vendor extension must not change the standard ACP handshake.
      prepareInitialNewSessionRequest: async () => ({
        requestMeta: {
          initialConfig: { modelId: "target-model", options: { sandbox_tier: "fast", reasoning_effort: "high" } },
        },
        appliedModelId: "target-model",
        appliedOptionIds: ["sandbox_tier", "reasoning_effort"],
      }),
    };
    const deps: PublicAcpComposerDependencies = {
      ...makeDeps(dir),
      resolveHostLaunch: () => ({
        command: process.execPath,
        args: [join(dir, "agent.mjs")],
        env: { CAPTURE: capturePath, ADVERTISE_INITIAL: "1" },
        unsetEnv: [],
        timeouts: {},
      }),
    };
    const runtime = await createPublicAcpSessionFromAwaitableAdapter(
      {
        kind: "create",
        sessionId: "sess-w77-1",
        cwd: dir,
        configuration: {
          mode: { value: null, updatedAtMs: 1 },
          model: { value: "target-model", updatedAtMs: 1, selectionSource: "explicit" },
          permissionIntent: { value: null, updatedAtMs: 1 },
          options: {
            sandbox_tier: { value: "fast", updatedAtMs: 1 },
            reasoning_effort: { value: "high", updatedAtMs: 1 },
          },
        },
      },
      {
        transport: { kind: "stdio", executable: { kind: "systemTool", id: "fixture-acp" }, timeouts: { initializeMs: 5000, idleMs: 20 } } as never,
      },
      deps,
      adapter,
    );
    try {
      const captured = JSON.parse(readFileSync(capturePath, "utf8")) as {
        requests: Array<{ method: string; params: unknown }>;
      };
      expect(captured.requests.map((r) => r.method)).toEqual([
        "initialize", "session/new", "session/set_config_option", "session/set_model", "session/set_config_option",
      ]);
      expect(captured.requests[1]!.params).not.toHaveProperty("_meta.initialConfig");
      expect(captured.requests[2]!.params).toMatchObject({ configId: "sandbox_tier", value: "fast" });
      expect(captured.requests[3]!.params).toMatchObject({ modelId: "target-model" });
      expect(captured.requests[4]!.params).toMatchObject({ configId: "reasoning_effort", value: "high" });
    } finally {
      await runtime.dispose();
    }
  }, 30_000);
});
