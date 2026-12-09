import { afterEach, describe, expect, it, vi } from "vitest";

describe("W62-CLI-REG relayAccess descriptors zero-AJV cold-import contract", () => {
  afterEach(() => {
    vi.doUnmock("@happier-dev/protocol/plugins/actions/json-schema-validation");
    vi.resetModules();
  });

  it("loads relayAccess descriptors and validates builtin configs with 0 AJV module loads", async () => {
    let ajvValidationLoads = 0;
    vi.resetModules();
    vi.doMock("@happier-dev/protocol/plugins/actions/json-schema-validation", () => {
      ajvValidationLoads += 1;
      throw new Error("Unexpected eager import of @happier-dev/protocol/plugins/actions/json-schema-validation");
    });

    const descriptors = await import("./descriptors.js");
    expect(ajvValidationLoads).toBe(0);
    expect(descriptors.relayAccessProviderIds).toEqual([
      "localOnly", "lan", "tailscaleServe", "tailscaleFunnel",
      "cloudflareQuick", "cloudflareNamed", "tailscale", "caddy",
    ]);
    expect(descriptors.filterRelayAccessProviderDescriptors({ allowTailscale: false, allowCloudflareTunnel: false }).map(d => d.id))
      .toEqual(["localOnly", "lan", "cloudflareQuick", "tailscale", "caddy"]);

    expect(descriptors.createBuiltinRelayAccessSelection("lan", { url: "https://lan.example.test" })).toEqual({
      provider: { kind: "builtin", id: "lan" },
      config: { url: "https://lan.example.test" },
      credentialRefs: [],
    });
    expect(() => descriptors.createBuiltinRelayAccessSelection("lan", { url: "" })).toThrow(/invalid_access_provider_selection/);
    expect(() => descriptors.createBuiltinRelayAccessSelection("lan", { url: "https://lan.example.test", extra: true })).toThrow(/invalid_access_provider_selection/);
    expect(descriptors.parseBuiltinRelayAccessConfig({
      provider: { kind: "builtin", id: "localOnly" },
      config: {},
      credentialRefs: [{
        purpose: "undeclared.purpose",
        credentialRef: { kind: "connectedAccount", account: { service: { pluginId: "p", localId: "s" }, accountId: "a" } },
      }],
    })).toBeNull();
    expect(ajvValidationLoads).toBe(0);
  });
});
