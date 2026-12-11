import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import type { PluginInvocationContext } from "@happier-dev/plugin-sdk";
import { coderRuntime } from "./runtime.js";
import { coderWorkspaceName } from "./nativeClient.js";
import { ACCOUNT_SERVICE, DEPENDENCY_ID, type CoderResource } from "./schemas.js";

function delay(ms: number) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function median(values: number[]) {
  const s = [...values].sort((a, b) => a - b);
  return Number(s[Math.floor(s.length / 2)]!.toFixed(3));
}

const managedId = "managed-w87-stream";
const workspaceName = coderWorkspaceName(managedId);
const resource: CoderResource = {
  workspaceId: "ws-w87",
  ownerId: "user-w87",
  ownerName: "alice",
  workspaceName,
  organizationId: "org-1",
  templateId: "tpl-1",
  agentName: "main",
  managedId,
};

function makeContext(opts: {
  latencyMs: number;
  failCheck?: boolean;
  failGuest?: boolean;
  onInFlight: (delta: number) => void;
}): PluginInvocationContext {
  const workspaceDto = {
    id: "ws-w87",
    name: workspaceName,
    owner_id: "user-w87",
    owner_name: "alice",
    organization_id: "org-1",
    template_id: "tpl-1",
    dormant_at: null,
    latest_build: {
      id: "build-1",
      workspace_id: "ws-w87",
      status: "running",
      transition: "start",
      template_version_id: "tv-1",
      job: { status: "succeeded" },
      resources: [{ agents: [{ id: "ag-1", name: "main", status: "connected", directory: "/home/coder" }] }],
    },
  };
  return {
    invokedAtMs: 1000,
    signal: new AbortController().signal,
    services: {
      connectedAccounts: {
        getBinding: async () => ({
          account: { service: ACCOUNT_SERVICE, accountId: "acct-1" },
        }),
        materialize: async () => ({
          kind: "environment",
          env: { CODER_URL: "https://coder.example.test", CODER_SESSION_TOKEN: "coder-session-token" },
        }),
      },
      http: {
        request: async ({ url }: { url: string }) => {
          opts.onInFlight(1);
          try {
            if (opts.latencyMs > 0) await delay(opts.latencyMs);
            const json = (status: number, body: unknown) => ({
              status,
              finalUrl: url,
              headers: { "content-type": "application/json" },
              body: new TextEncoder().encode(JSON.stringify(body)),
            });
            if (url.includes("/api/v2/users/me")) {
              if (opts.failCheck) return json(401, { message: "unauthorized" });
              return json(200, { id: "user-w87", username: "alice" });
            }
            if (url.includes("/api/v2/workspaces/ws-w87")) {
              if (opts.failGuest) return json(404, { message: "missing" });
              return json(200, workspaceDto);
            }
            throw new Error(`Unexpected URL: ${url}`);
          } finally {
            opts.onInFlight(-1);
          }
        },
        openWebSocket: async () => { throw new Error("unexpected websocket"); },
      },
      managedServices: {
        dependencies: {
          status: async (dependencyId: string) => {
            expect(dependencyId).toBe(DEPENDENCY_ID);
            opts.onInFlight(1);
            try {
              if (opts.latencyMs > 0) await delay(opts.latencyMs);
              return { state: "ready", executable: "/usr/local/bin/coder" };
            } finally {
              opts.onInFlight(-1);
            }
          },
        },
      },
      machineProvisioners: {
        waitForNativeObservation: async () => {},
      },
      exec: {
        run: async () => ({
          stdout: new Uint8Array(),
          stderr: new Uint8Array(),
          stdoutTruncated: false,
          stderrTruncated: false,
          termination: { observed: { kind: "exit", exitCode: 0 }, requestedBy: { kind: "none" } },
        }),
        spawn: async () => ({
          stdin: { write: async () => {}, close: async () => {} },
          stdout: { [Symbol.asyncIterator]: async function* () {} },
          stderr: { [Symbol.asyncIterator]: async function* () {} },
          wait: async () => ({ observed: { kind: "exit", exitCode: 0 }, requestedBy: { kind: "none" } }),
          terminate: async () => {},
        }),
      },
    },
  } as unknown as PluginInvocationContext;
}

describe("W87-W6 Coder runtime.stream() parallel transport+guest cost contract", () => {
  it("overlaps checkedTransport() and client.guest() in stream() while preserving checkedTransport failure precedence", async () => {
    const runOnce = async (latencyMs: number) => {
      let inFlight = 0;
      let maxInFlight = 0;
      const rt = await coderRuntime(makeContext({
        latencyMs,
        onInFlight: (d) => { inFlight += d; maxInFlight = Math.max(maxInFlight, inFlight); },
      }));
      const t0 = performance.now();
      const handle = await rt.stream({ resource, argv: ["sh", "-c", "true"], allowWake: false });
      const elapsed = performance.now() - t0;
      return { elapsed, maxInFlight, handle };
    };

    await runOnce(5);
    const times: number[] = [];
    let observedMaxInFlight = 0;
    for (let i = 0; i < 5; i++) {
      const res = await runOnce(25);
      times.push(res.elapsed);
      observedMaxInFlight = Math.max(observedMaxInFlight, res.maxInFlight);
    }
    console.log("W87_BENCH_W6=" + JSON.stringify({ medianMs: median(times), maxInFlight: observedMaxInFlight, samples: times.map(t => Number(t.toFixed(2))) }));

    // Negative parity: when BOTH checkedTransport (401) and guest (404) fail, checkedTransport refusal wins!
    const bothFailRt = await coderRuntime(makeContext({
      latencyMs: 0, failCheck: true, failGuest: true, onInFlight: () => {},
    }));
    await expect(bothFailRt.stream({ resource, argv: ["true"], allowWake: false }))
      .rejects.toMatchObject({ code: "credential_unavailable" });

    // Cost contract: checkedTransport() + client.guest() overlap in 1 wave (/users/me shared + dependency status + workspace GET => maxInFlight >= 3, was 2)
    expect(observedMaxInFlight).toBeGreaterThanOrEqual(3);
  });
});
