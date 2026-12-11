import { afterEach, describe, expect, it, vi } from "vitest";
import { encodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { createSessionContentEncryption } from "./openSessionDataKey.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("W84 SDK live session encryption cost contract", () => {
  it("imports the WebCrypto AES-GCM key once across 100 encryptRaw + 100 decryptRaw calls while preserving auth and zeroization", async () => {
    const key = new Uint8Array(32).fill(42);
    const encryption = createSessionContentEncryption(key);

    const importKeySpy = vi.spyOn(globalThis.crypto.subtle, "importKey");
    const payloads = Array.from({ length: 100 }, (_, i) => ({
      role: "user",
      content: { type: "text", text: `message-${i}` },
    }));

    const sealed: string[] = [];
    for (const payload of payloads) {
      sealed.push(await encryption.encryptRaw(payload));
    }
    const opened: unknown[] = [];
    for (const ciphertext of sealed) {
      opened.push(await encryption.decryptRaw(ciphertext));
    }

    expect(opened).toEqual(payloads);
    // BEFORE: 200 crypto.subtle.importKey calls (1 per encryptRaw + 1 per decryptRaw).
    // AFTER: 1 crypto.subtle.importKey call reused for the session lifetime.
    expect(importKeySpy.mock.calls.length).toBe(1);

    // Wrong key must still fail authentication cleanly with null.
    const wrongKeyEncryption = createSessionContentEncryption(new Uint8Array(32).fill(99));
    expect(await wrongKeyEncryption.decryptRaw(sealed[0]!)).toBeNull();

    // Non-v0 bundle version must still return null.
    const nonV0 = encodeBase64(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]), "base64");
    expect(await encryption.decryptRaw(nonV0)).toBeNull();

    // Disposing (zeroing) key before first use must not retain original key bytes.
    const zeroedKey = new Uint8Array(32).fill(42);
    const disposedBeforeUse = createSessionContentEncryption(zeroedKey);
    zeroedKey.fill(0);
    expect(await disposedBeforeUse.decryptRaw(sealed[0]!)).toBeNull();
  });
});
