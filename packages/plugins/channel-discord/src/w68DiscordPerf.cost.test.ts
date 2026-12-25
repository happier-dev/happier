import { afterEach, describe, expect, it, vi } from "vitest";
import { encodeBase64 } from "@happier-dev/plugin-sdk/protocol";
import { DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1 } from "@happier-dev/plugin-sdk/webhooks";
import { conversationConnectionWebhookSourceInstanceIdV1 } from "@happier-dev/channels-protocol/v1";
import { resolveDiscordEndpointCandidates, type DiscordKnownChannel } from "./discordEndpointResolution.js";
import { createDiscordBotApi } from "./discordApi.js";
import { receiveDiscordHomeGatewayDelivery } from "./homeGatewayWebhookAction.js";
import { DISCORD_HOME_GATEWAY_WEBHOOK_ID, DISCORD_PLUGIN_ID } from "./discordPluginConstants.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("W68-PLUGINS-CHAN-P7 channel-discord performance cost contracts", () => {
  it("resolveDiscordEndpointCandidates lowercases query once instead of once per known channel", () => {
    const query = "SUPPORT-ALERT-CHANNEL";
    const knownChannels: DiscordKnownChannel[] = Array.from({ length: 200 }, (_, i) => ({
      channelId: `ch-${i}`,
      kind: "shared",
      label: i === 150 ? "support-alert-channel" : `general-${i}`,
    }));

    const origLower = String.prototype.toLocaleLowerCase;
    let queryLowerCalls = 0;
    vi.spyOn(String.prototype, "toLocaleLowerCase").mockImplementation(function (this: string) {
      if (this === query) queryLowerCalls += 1;
      return origLower.call(this);
    });

    const result = resolveDiscordEndpointCandidates({ query, knownChannels });
    expect(result).toHaveLength(1);
    expect(result[0]?.id).toBe("discord:channel:ch-150");
    // On HEAD: lowercases query 200 times (once per channel) and builds 200 endpoint objects.
    expect(queryLowerCalls).toBe(1);
  });

  it("createDiscordBotApi reuses module-level TextEncoder and TextDecoder across API requests", async () => {
    const OrigEncoder = globalThis.TextEncoder;
    const OrigDecoder = globalThis.TextDecoder;
    const responseBody = new OrigEncoder().encode(JSON.stringify({ id: "thread-1", name: "Alerts", type: 11, parent_id: "ch-1" }));
    let encoderCalls = 0;
    let decoderCalls = 0;
    vi.stubGlobal("TextEncoder", vi.fn(function (this: unknown) {
      encoderCalls += 1;
      return new OrigEncoder();
    }));
    vi.stubGlobal("TextDecoder", vi.fn(function (this: unknown, ...args: ConstructorParameters<typeof TextDecoder>) {
      decoderCalls += 1;
      return new OrigDecoder(...args);
    }));

    const api = createDiscordBotApi({
      token: "bot-token",
      http: {
        request: async ({ url }) => ({ status: 201, finalUrl: url, headers: {}, body: responseBody }),
      },
    });

    for (let i = 0; i < 15; i += 1) {
      const res = await api.createThread({ channelId: "ch-1", name: "Alerts" });
      expect(res.kind).toBe("created");
    }
    // On HEAD: constructs 15 TextEncoders and 15 TextDecoders.
    expect(encoderCalls).toBe(0);
    expect(decoderCalls).toBe(0);
  });

  it("receiveDiscordHomeGatewayDelivery reuses module-level TextDecoder across webhook deliveries", async () => {
    const OrigDecoder = globalThis.TextDecoder;
    const body = new TextEncoder().encode(JSON.stringify({ invalid: true }));
    let decoderCalls = 0;
    vi.stubGlobal("TextDecoder", vi.fn(function (this: unknown, ...args: ConstructorParameters<typeof TextDecoder>) {
      decoderCalls += 1;
      return new OrigDecoder(...args);
    }));

    const rawInput = {
      v: 1,
      endpoint: {
        webhookContribution: { pluginId: DISCORD_PLUGIN_ID, localId: DISCORD_HOME_GATEWAY_WEBHOOK_ID },
        webhookEndpointId: "wh_ep_AAECAwQFBgcICQoLDA0ODw",
        sourceInstanceId: conversationConnectionWebhookSourceInstanceIdV1("conn-1"),
      },
      verified: { verifier: DISCORD_GATEWAY_WEBHOOK_VERIFIER_V1 },
      delivery: { deliveryId: "del-1", attempt: 1, replay: 0, providerDeliveryId: "prov-1", receivedAtMs: 1_798_000_000_000 },
      request: { contentType: "application/json", headers: [], rawBodyBytes: body.byteLength, rawBodyBase64: encodeBase64(body, "base64") },
    };
    const context = {
      surface: "plugin",
      caller: {
        kind: "host",
        domain: "ingress",
        originSurface: "webhook",
        contribution: { id: DISCORD_HOME_GATEWAY_WEBHOOK_ID, qualifiedId: `${DISCORD_PLUGIN_ID}/${DISCORD_HOME_GATEWAY_WEBHOOK_ID}` },
      },
      signal: new AbortController().signal,
      services: { actions: { execute: async () => ({}) } },
    } as unknown as Parameters<typeof receiveDiscordHomeGatewayDelivery>[1];

    for (let i = 0; i < 15; i += 1) {
      const res = await receiveDiscordHomeGatewayDelivery(rawInput, context);
      expect(res.kind).toBe("deadLetter");
    }
    // On HEAD: constructs 15 TextDecoder instances.
    expect(decoderCalls).toBe(0);
  });
});
