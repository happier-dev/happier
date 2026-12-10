import type { JsonValue } from "@happier-dev/plugin-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

describe("probeAcpCatalogs W70 cold-import cost contract", () => {
  afterEach(() => {
    vi.doUnmock("@agentclientprotocol/sdk/unstable");
    vi.doUnmock("@/agent/acp/sessionSettings/sessionSettingsState");
    vi.resetModules();
  }, 30_000);

  it("imports probeAcpCatalogs and runs probeAcpCatalogs without loading sessionSettingsState or @agentclientprotocol/sdk/unstable", async () => {
    vi.resetModules();
    vi.doMock("@agentclientprotocol/sdk/unstable", () => {
      throw new Error("probeAcpCatalogs must not eagerly load @agentclientprotocol/sdk/unstable");
    });
    vi.doMock("@/agent/acp/sessionSettings/sessionSettingsState", () => {
      throw new Error("probeAcpCatalogs must not eagerly load sessionSettingsState on module load");
    });

    const mod = await import("./probeAcpCatalogs");
    expect(typeof mod.probeAcpCatalogs).toBe("function");
    expect(typeof mod.probeAcpSessionControls).toBe("function");
    expect(typeof mod.probeAcpSessionControlsFromBackend).toBe("function");

    const controller = new AbortController();
    let notify: ((message: { method: string; params?: unknown }) => void) | undefined;
    const result = await mod.probeAcpCatalogs({
      cwd: "/tmp",
      signal: controller.signal,
      client: {
        onRequest: () => ({ dispose: async () => {} }),
        notify: async () => {},
        onNotification: (listener) => {
          notify = listener as typeof notify;
          return { dispose: async () => {} };
        },
        request: async (method): Promise<JsonValue> => {
          if (method === "initialize") return { agentCapabilities: {} };
          if (method === "session/new") {
            queueMicrotask(() => {
              notify?.({
                method: "session/update",
                params: {
                  sessionId: "sess-1",
                  update: {
                    sessionUpdate: "available_commands_update",
                    availableCommands: [{ name: "review" }],
                  },
                },
              });
            });
            return { sessionId: "sess-1" };
          }
          return null;
        },
      },
    });
    expect(result).toEqual({ commands: [{ name: "review" }], skills: null });
  }, 30_000);
});
