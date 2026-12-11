import { definePlugin } from "@happier-dev/plugin-sdk";
import { createPluginHttpFixture, createPluginTestkit } from "@happier-dev/plugin-sdk/testing";
import { ConversationProvidersContributionProtocolV1 } from "@happier-dev/channels-protocol/v1";
import type { PluginServices } from "@happier-dev/plugin-sdk";
import { describe, expect, it, vi } from "vitest";
import { createConversationSessionProjectionFrontierRow } from "./sessionProjection.js";
import { createCurrentConversationConnectionFixture } from "./testkit/currentConnectionFixture.js";
import { createChannelsJourneyFixture } from "./testkit/channelsJourney.js";

describe("W85 channels outward permission mediation parallelism cost contract", () => {
  it("admits and delivers multiple concurrent pending permission requests in parallel", async () => {
    const pluginId = "acme.w85.parallel.conversation";
    const origin = {
      serverIdentityId: "srv_plugin_testkit",
      materializationRef: {
        pluginId,
        machineId: "w85-machine",
        materializationId: "w85-mat",
      },
    } as const;
    const operations = ConversationProvidersContributionProtocolV1.operations;

    let activeSends = 0;
    let peakSends = 0;
    const send = vi.fn(async () => {
      activeSends += 1;
      if (activeSends > peakSends) peakSends = activeSends;
      try {
        await new Promise((r) => setTimeout(r, 25));
        return { status: 200, finalUrl: "https://external.example/send", headers: {}, body: new Uint8Array() };
      } finally {
        activeSends -= 1;
      }
    });

    const plugin = definePlugin({
      id: pluginId,
      version: "1.0.0",
      actions: {
        setup: { title: "Setup", surfaces: ["plugin"], dangerLevel: "safe", run() { throw new Error("unused"); } },
        test: { title: "Test", surfaces: ["plugin"], dangerLevel: "safe", run() { throw new Error("unused"); } },
        send: {
          title: "Send",
          surfaces: ["plugin"],
          dangerLevel: "writesRemote",
          inputSchema: operations.messageDeliver.declaration.input.schema.jsonSchema,
          resultSchema: operations.messageDeliver.declaration.resultSchema.jsonSchema,
          async run(_input, context) {
            await context.services.http.request({ method: "POST", url: "https://external.example/send", redirect: "error" });
            return { kind: "delivered", providerMessageIds: ["receipt-1"] };
          },
        },
      },
      contributesTo: {
        "happier.channels": {
          providers: {
            external: ConversationProvidersContributionProtocolV1.contribute({
              descriptor: { v: 1, displayName: "W85 test" },
              operations: {
                setup: operations.setup.bind("setup"),
                connectionTest: operations.connectionTest.bind("test"),
                messageDeliver: operations.messageDeliver.bind("send"),
              },
            }),
          },
        },
      },
    });

    const provider = await createPluginTestkit({
      manifest: plugin.manifest,
      module: plugin,
      resolveCurrentPluginMaterializationRef: () => origin.materializationRef,
      services: {
        http: createPluginHttpFixture({
          request: send,
          async openWebSocket() { throw new Error("No socket"); },
        }),
      },
    });

    const connection = createCurrentConversationConnectionFixture({
      connectionId: "connection-1",
      authority: {
        providerPluginId: pluginId,
        providerContributionSelection: { contributionId: "external" },
        providerSetupInput: { source: "test" },
        credentialRef: null,
        transportOrigin: origin,
        providerConnectionKey: "w85-conn",
        providerConfig: { account: "w85" },
        routingIdentityKey: "a".repeat(43),
        integrationPrincipal: { id: "w85-principal" },
        authorityEpoch: 4,
      },
    });

    const binding = {
      id: "binding-1",
      "record-kind": "binding",
      v: 1,
      "connection-id": "connection-1",
      "binding-id": "binding-1",
      "session-id": "session-1",
      "created-at": 0,
      "updated-at": 0,
      payload: {
        authorityEpoch: 7,
        enabled: true,
        deletionState: "none",
        endpoint: { kind: "direct" as const, audience: "direct" as const, id: "chat-1" },
        target: {
          kind: "session" as const,
          sessionId: "session-1",
          policy: {
            deliveryMode: "mirrorSession" as const,
            permissionCeiling: "read-only" as const,
            approvals: { kind: "enabled" as const, maximumScope: "session" as const, principalIds: ["principal-1"] },
            newSession: { kind: "off" as const },
          },
        },
        allowedPrincipalIds: ["principal-1"],
        allowBotSenders: false,
        inputMode: "allAllowedMessages",
        inboundDebounceMs: 0,
        linkPreviewPolicy: "suppress",
        senderFeedback: "off",
      },
    };

    const requests = Array.from({ length: 5 }, (_, i) => ({
      kind: "permission" as const,
      requestId: `req-${i}`,
      turnId: `turn-${i}`,
      createdAtMs: 100 + i,
      allowedScopes: ["request" as const],
      agentRequestSummary: { kind: "permission" as const, toolLabel: "Bash", title: "Run cmd", detail: `cmd-${i}` },
    }));

    const actions = {
      execute: async (action: string) =>
        action === "session.permission.remote.pending.list"
          ? { requests, truncated: false, nextCursor: null }
          : {
              ok: true,
              projection: "externalShareableV1",
              sessionId: "session-1",
              scannedThroughSeq: 0,
              hasMore: false,
              items: [],
            },
    } as unknown as PluginServices["actions"];

    const sessions = { get: async () => ({ watch: () => ({ dispose() {} }) }) } as unknown as PluginServices["sessions"];
    const fixture = await createChannelsJourneyFixture({
      provider,
      connection,
      binding,
      actions,
      sessions,
      resolveCurrentProviderExecutionOrigin: () => origin,
    });

    try {
      await fixture.state.put(
        createConversationSessionProjectionFrontierRow({
          bindingId: "binding-1",
          targetSessionId: "session-1",
          transcriptCursor: null,
          lastScannedSeq: 0,
          revision: 1,
          now: 0,
        }),
        { expectedRevision: "absent" },
      );

      await fixture.outward();
      expect(send).toHaveBeenCalledTimes(5);
      expect(peakSends).toBeGreaterThanOrEqual(4);
    } finally {
      await fixture.dispose();
      await provider.dispose();
    }
  });
});
