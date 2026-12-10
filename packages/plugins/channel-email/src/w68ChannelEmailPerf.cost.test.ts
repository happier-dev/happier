import { afterEach, describe, expect, it, vi } from "vitest";
import { encodeBase64 } from "@happier-dev/plugin-sdk/protocol";
import { conversationConnectionWebhookSourceInstanceIdV1 } from "@happier-dev/channels-protocol/v1";
import { evaluateEmailTrust } from "./email/trust.js";
import { receiveResendEmail } from "./resendWebhook.js";
import { EMAIL_CHANNEL_PLUGIN_ID, EMAIL_RESEND_WEBHOOK_ID } from "./constants.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("W68-PLUGINS-CHAN-P7 channel-email performance cost contracts", () => {
  it("evaluateEmailTrust tokenizes Authentication-Results without per-character RegExp.prototype.test calls", () => {
    const testSpy = vi.spyOn(RegExp.prototype, "test");
    const header = "receiver.example; dmarc=pass header.from=batiplus.ch; dkim=pass header.d=batiplus.ch; spf=pass smtp.mailfrom=sales@batiplus.ch";
    const hdrs = new Map<string, readonly string[]>([["authentication-results", [header]]]);

    for (let i = 0; i < 50; i += 1) {
      const res = evaluateEmailTrust({
        headers: hdrs,
        from: "sales@batiplus.ch",
        sender: null,
        strategy: { kind: "authenticationResults", authservId: "receiver.example" },
      });
      expect(res).toEqual({ trusted: true, markersMissing: false });
    }

    // On HEAD: ~6,600 RegExp.test calls (one per character in header); after: bounded by tokens (<= 900).
    expect(testSpy.mock.calls.length).toBeLessThanOrEqual(900);
  });

  it("receiveResendEmail reuses module-level TextDecoder across webhook deliveries", async () => {
    const OrigDecoder = globalThis.TextDecoder;
    const body = new TextEncoder().encode(JSON.stringify({
      type: "email.received",
      data: { email_id: "56761188-7520-42d8-8898-ff6fc54ce618", message_id: "<m1@example.com>" },
    }));
    let decoderCalls = 0;
    vi.stubGlobal("TextDecoder", vi.fn(function (this: unknown, ...args: ConstructorParameters<typeof TextDecoder>) {
      decoderCalls += 1;
      return new OrigDecoder(...args);
    }));

    const rawInput = {
      v: 1,
      endpoint: {
        webhookContribution: { pluginId: EMAIL_CHANNEL_PLUGIN_ID, localId: EMAIL_RESEND_WEBHOOK_ID },
        webhookEndpointId: "wh_ep_AAECAwQFBgcICQoLDA0ODw",
        sourceInstanceId: conversationConnectionWebhookSourceInstanceIdV1("conn-1"),
      },
      verified: { verifier: "inbound_email_webhook_v1" },
      delivery: { deliveryId: "del-1", attempt: 1, replay: 0, providerDeliveryId: "prov-1", receivedAtMs: 1_798_000_000_000 },
      request: { contentType: "application/json", headers: [], rawBodyBytes: body.byteLength, rawBodyBase64: encodeBase64(body, "base64") },
    };
    const context = {
      surface: "plugin",
      caller: {
        kind: "host",
        domain: "ingress",
        originSurface: "webhook",
        contribution: { qualifiedId: `${EMAIL_CHANNEL_PLUGIN_ID}/${EMAIL_RESEND_WEBHOOK_ID}` },
      },
      signal: new AbortController().signal,
      services: {
        actions: {
          execute: async () => ({}),
        },
      },
    } as unknown as Parameters<typeof receiveResendEmail>[1];

    for (let i = 0; i < 15; i += 1) {
      const res = await receiveResendEmail(rawInput, context);
      expect(res.kind).toBe("settled");
    }

    // On HEAD: constructs 15 TextDecoder instances.
    expect(decoderCalls).toBe(0);
  });
});
