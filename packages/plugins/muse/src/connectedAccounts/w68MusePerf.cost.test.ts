import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveMuseNativeAccessExpiryMs } from "./nativeAuth.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("W68-PLUGINS-CHAN-P7 muse performance cost contracts", () => {
  it("resolveMuseNativeAccessExpiryMs reuses module-level TextDecoder", () => {
    const OrigDecoder = globalThis.TextDecoder;
    let decoderCalls = 0;
    vi.stubGlobal("TextDecoder", vi.fn(function (this: unknown, ...args: ConstructorParameters<typeof TextDecoder>) {
      decoderCalls += 1;
      return new OrigDecoder(...args);
    }));

    const payload = Buffer.from(JSON.stringify({ exp: 1_800_000_000 })).toString("base64url");
    const token = `eyJhbGciOiJub25lIn0.${payload}.sig`;
    for (let i = 0; i < 40; i += 1) {
      expect(resolveMuseNativeAccessExpiryMs(token)).toBe(1_800_000_000_000);
    }

    // On HEAD: constructs 40 TextDecoder instances.
    expect(decoderCalls).toBe(0);
  });
});
