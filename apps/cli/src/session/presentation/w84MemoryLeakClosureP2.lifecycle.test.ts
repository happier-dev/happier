import { getEventListeners } from "node:events";
import { describe, expect, it, vi } from "vitest";

import type { AgentState } from "@/api/types";
import type { RpcHandler } from "@/api/rpc/types";
import type { SessionClientPort } from "@/api/session/sessionClientPort";
import {
  CURRENT_SESSION_PRESENTATION_ACK_RPC_METHOD,
  CURRENT_SESSION_PRESENTATION_AGENT_STATE_KEY,
  CURRENT_SESSION_PRESENTATION_BIND_RPC_METHOD,
  CurrentSessionPresentationStateV1Schema,
} from "@happier-dev/protocol/sessions/presentation/currentSessionPresentationV1";
import { SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS } from "@happier-dev/protocol/rpc";
import { createCurrentSessionPresentationService } from "./currentSessionPresentationService";
import { registerCurrentSessionUiBinding } from "./currentSessionUiBindings";
import {
  createNativeAgentExecutionRunHostServices,
  createNativeAgentSessionHostServiceOwners,
} from "@/agent/runtime/registry/engineRegistry/nativeAgentSessionHostServiceOwners";
import { publishShutdownStateBestEffort } from "@/daemon/lifecycle/publishShutdownState";
import type { HostCurrentSessionUiServices } from "@/agent/runtime/state/currentSessionUiTypes";

async function forceGcAndSettle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    global.gc?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  global.gc?.();
}

describe("w84 CLI lifecycle memory leak closure pass #2", () => {
  it("C1: currentSessionPresentationService removes AbortSignal listeners when presentation intents settle", async () => {
    let agentState: AgentState = {};
    const handlers = new Map<string, RpcHandler>();
    const session = {
      sessionId: "session-leak-c1",
      rpcHandlerManager: {
        registerHandler: (method: string, handler: RpcHandler) =>
          handlers.set(method, (data, context) =>
            handler(
              data,
              context ?? {
                signal: new AbortController().signal,
                authorization: {
                  kind: SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.CURRENT_SESSION_PRESENTATION_ORIGIN,
                  sessionId: "session-leak-c1",
                  accountId: "owner-1",
                  connectionId: "conn-1",
                },
              },
            ),
          ),
        invokeLocal: async (method: string, params: unknown) => await handlers.get(method)?.(params),
      },
      updateAgentState: async (updater: (state: AgentState) => AgentState) => {
        agentState = updater(agentState);
        const state = CurrentSessionPresentationStateV1Schema.parse(
          (agentState as Record<string, unknown>)[CURRENT_SESSION_PRESENTATION_AGENT_STATE_KEY],
        );
        if (state.command) {
          const command = state.command;
          const hostNonce = state.hostNonce;
          queueMicrotask(() => {
            void handlers.get(CURRENT_SESSION_PRESENTATION_ACK_RPC_METHOD)?.({
              hostNonce,
              clientId: "client-1",
              commandId: command.id,
              result: command.kind === "composer.replace"
                ? { status: "applied", revision: 1 }
                : { status: "applied" },
            });
          });
        }
      },
    } as Pick<SessionClientPort, "sessionId" | "rpcHandlerManager" | "updateAgentState">;

    const sessionController = new AbortController();
    const requestController = new AbortController();
    const presentation = createCurrentSessionPresentationService({
      session,
      signal: sessionController.signal,
      isCurrent: () => true,
      ackTimeoutMs: 500,
    });

    await handlers.get(CURRENT_SESSION_PRESENTATION_BIND_RPC_METHOD)?.({
      clientId: "client-1",
      focused: true,
      draftRevision: 0,
    });

    const baselineSessionListeners = getEventListeners(sessionController.signal, "abort").length;
    const baselineRequestListeners = getEventListeners(requestController.signal, "abort").length;
    const CYCLES = 100;

    for (let i = 0; i < CYCLES; i += 1) {
      const r1 = await presentation.replaceComposerText(
        { operationId: `op-replace-${i}`, text: `draft-${i}` },
        { signal: requestController.signal },
      );
      expect(r1.status).toBe("applied");
      const r2 = await presentation.present(
        {
          operationId: `op-present-${i}`,
          intent: { kind: "viewer.open", source: "computer" },
        },
        { signal: requestController.signal },
      );
      expect(r2.status).toBe("applied");
    }

    const sessionDelta = getEventListeners(sessionController.signal, "abort").length - baselineSessionListeners;
    const requestDelta = getEventListeners(requestController.signal, "abort").length - baselineRequestListeners;
    console.log(`[METRIC][C1] cycles=${CYCLES * 2} sessionAbortDelta=${sessionDelta} requestAbortDelta=${requestDelta}`);

    expect(sessionDelta).toBe(0);
    expect(requestDelta).toBe(0);
    sessionController.abort();
  });

  it("C2: registerCurrentSessionUiBinding removes AbortSignal listener on dispose", async () => {
    const hostController = new AbortController();
    const CYCLES = 200;

    for (let i = 0; i < CYCLES; i += 1) {
      const service = {} as unknown as HostCurrentSessionUiServices;
      const dispose = registerCurrentSessionUiBinding({
        sessionId: `session-c2-${i}`,
        service,
        signal: hostController.signal,
        isCurrent: () => true,
      });
      dispose();
    }

    const listenersRemaining = getEventListeners(hostController.signal, "abort").length;
    console.log(`[METRIC][C2] cycles=${CYCLES} abortListeners=${listenersRemaining}`);

    expect(listenersRemaining).toBe(0);
    hostController.abort();
  });

  it("C3: nativeAgentSessionHostServiceOwners removes AbortSignal listeners on dispose for both owner factories", async () => {
    const sharedController = new AbortController();
    const CYCLES = 80;
    const baseline = getEventListeners(sharedController.signal, "abort").length;

    for (let i = 0; i < CYCLES; i += 1) {
      const owners = createNativeAgentSessionHostServiceOwners({
        runtimeRegistry: null,
        runtimeAuthority: { runtimeCapabilities: [] },
        identity: { pluginId: "happier.agent.test", agentId: "test", occurrenceId: `occ-${i}` },
        backend: {
          id: "test",
          agentId: "test",
          provenance: "first_party",
          source: { kind: "bundled" },
          definition: { kindVersion: 1, id: "test", agentId: "test" },
        },
        agent: {
          id: "test",
          provenance: "first_party",
          source: { kind: "bundled" },
          definition: { kindVersion: 1, id: "test", ownedBackendIds: ["test"] },
        },
        hostSession: {
          session: { getMetadataSnapshot: () => null },
          machineId: "machine-1",
          permissionHandler: { handleToolCall: async () => { throw new Error("unused"); } },
        },
        sessionId: `session-c3-${i}`,
        directory: "/tmp",
        signal: sharedController.signal,
        happyHomeDir: "/tmp",
      });
      await owners.dispose();

      const runServices = createNativeAgentExecutionRunHostServices({
        signal: sharedController.signal,
        executionRunId: `run-c3-${i}`,
        directory: "/tmp",
        machineId: "machine-1",
        accountSettings: null,
        runtimeRegistry: null,
        runtimeAuthority: { runtimeCapabilities: [] },
        pluginId: "happier.agent.test",
        agentId: "test",
        happyHomeDir: "/tmp",
      });
      await runServices.dispose();
    }

    await forceGcAndSettle();
    const leaked = getEventListeners(sharedController.signal, "abort").length - baseline;
    console.log(`[METRIC][C3] cycles=${CYCLES * 2} abortListenersDelta=${leaked}`);
    expect(leaked).toBe(0);
    sharedController.abort();
  });

  it("C4: publishShutdownStateBestEffort clears its race timeout immediately when state publish resolves", async () => {
    vi.useFakeTimers();
    try {
      const CYCLES = 100;
      for (let i = 0; i < CYCLES; i += 1) {
        await publishShutdownStateBestEffort({
          apiMachine: {
            updateDaemonState: async () => undefined,
            shutdown: async () => undefined,
          },
          source: "happier-cli",
          timeoutMs: 30_000,
          warn: () => undefined,
        });
      }
      const danglingTimers = vi.getTimerCount();
      console.log(`[METRIC][C4] cycles=${CYCLES} danglingTimers=${danglingTimers}`);
      expect(danglingTimers).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
