import { afterEach, describe, expect, it, vi } from "vitest";
import { basicAuthorization, decodeDataForSeoResponse } from "./provider.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("W68-PLUGINS-CHAN-P7 seo-dataforseo performance cost contracts", () => {
  it("basicAuthorization and decodeDataForSeoResponse reuse module-level TextEncoder and TextDecoder", () => {
    const OrigEncoder = globalThis.TextEncoder;
    const OrigDecoder = globalThis.TextDecoder;
    const body = new OrigEncoder().encode(JSON.stringify({
      status_code: 20000,
      tasks: [{ status_code: 20000, result: [{ items: [] }] }],
    }));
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

    for (let i = 0; i < 40; i += 1) {
      expect(basicAuthorization("user", "pass")).toMatch(/^Basic /);
      expect(decodeDataForSeoResponse({ status: 200, body })).toHaveLength(1);
    }
    // On HEAD: constructs 40 TextEncoders and 40 TextDecoders.
    expect(encoderCalls).toBe(0);
    expect(decoderCalls).toBe(0);
  });
});
