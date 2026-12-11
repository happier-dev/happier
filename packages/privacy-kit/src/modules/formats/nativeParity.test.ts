import { describe, expect, it, vi } from "vitest";
import * as stableBase64 from "@stablelib/base64";
import * as stableHex from "@stablelib/hex";

import { decodeBase64, encodeBase64 } from "./base64";
import { decodeHex, encodeHex } from "./hex";

describe("privacy-kit native Node base64/hex acceleration parity & contracts", () => {
    it("encodeBase64 and decodeBase64 match @stablelib/base64 bit-for-bit without pure-JS fallback on valid inputs", () => {
        const lengths = [0, 1, 2, 3, 4, 5, 6, 7, 15, 16, 17, 31, 32, 33, 63, 64, 65, 255, 256, 257, 1023, 1024, 4096];
        // Precompute @stablelib/base64 reference outputs before spying on Coder.prototype
        const fixtures = lengths.map((len) => {
            const bytes = new Uint8Array(len);
            for (let i = 0; i < len; i += 1) bytes[i] = (i * 131 + 17) & 0xff;
            const backing = new Uint8Array(len + 13);
            backing.set(bytes, 7);
            const sub = backing.subarray(7, 7 + len);
            return {
                len,
                bytes,
                sub,
                expectedStd: stableBase64.encode(bytes),
                expectedUrl: stableBase64.encodeURLSafe(bytes),
            };
        });

        const coderEncodeSpy = vi.spyOn(stableBase64.Coder.prototype, "encode");
        const coderDecodeSpy = vi.spyOn(stableBase64.Coder.prototype, "decode");
        const fromSpy = vi.spyOn(Uint8Array, "from");
        try {
            for (const { len, bytes, sub, expectedStd, expectedUrl } of fixtures) {
                for (const input of [bytes, sub]) {
                    const std = encodeBase64(input, "base64");
                    const url = encodeBase64(input, "base64url");
                    expect(std).toBe(expectedStd);
                    expect(url).toBe(expectedUrl);

                    const decStd = decodeBase64(std, "base64");
                    const decUrl = decodeBase64(url, "base64url");
                    expect(decStd).toEqual(bytes);
                    expect(decUrl).toEqual(bytes);
                    expect(decStd.buffer).toBeInstanceOf(ArrayBuffer);
                    expect(decStd.byteOffset).toBe(0);
                    expect(decStd.buffer.byteLength).toBe(len);
                    expect(decUrl.buffer).toBeInstanceOf(ArrayBuffer);
                    expect(decUrl.byteOffset).toBe(0);
                    expect(decUrl.buffer.byteLength).toBe(len);

                    // Unpadded decoding parity for len >= 3 (encoded unpadded len >= 4)
                    if (len >= 3) {
                        const unpaddedStd = std.replace(/=+$/, "");
                        const unpaddedUrl = url.replace(/=+$/, "");
                        expect(decodeBase64(unpaddedStd, "base64")).toEqual(bytes);
                        expect(decodeBase64(unpaddedUrl, "base64url")).toEqual(bytes);
                    }
                }
            }

            // Explicit padded base64url vectors matching @stablelib/base64.encodeURLSafe
            expect(encodeBase64(new Uint8Array([251, 255]), "base64url")).toBe("-_8=");
            expect(encodeBase64(new Uint8Array([65]), "base64url")).toBe("QQ==");
            expect(decodeBase64("-_8=", "base64url")).toEqual(new Uint8Array([251, 255]));
            expect(decodeBase64("QQ==", "base64url")).toEqual(new Uint8Array([65]));

            // Cost contract: native Buffer fast path avoids pure-JS @stablelib/base64 Coder & Uint8Array.from copies
            expect(coderEncodeSpy).toHaveBeenCalledTimes(0);
            expect(coderDecodeSpy).toHaveBeenCalledTimes(0);
            expect(fromSpy).toHaveBeenCalledTimes(0);
        } finally {
            coderEncodeSpy.mockRestore();
            coderDecodeSpy.mockRestore();
            fromSpy.mockRestore();
        }

        // Strict invalid-input rejection parity with @stablelib/base64
        const invalidStd = [
            "Q",
            "QQ",
            "QQ=",
            "QQ===",
            "===",
            "====",
            "SGVsbG8!",
            "SGVs bG8=",
            "SGV@bG8=",
            "-_8=",
            "SGVs=G8=",
            "AAAA====",
            "SGVsbG8\n",
        ];
        for (const bad of invalidStd) {
            expect(() => stableBase64.decode(bad), `ref-std:${bad}`).toThrow();
            expect(() => decodeBase64(bad, "base64"), `std:${bad}`).toThrow();
        }
        const invalidUrl = ["Q", "QQ", "QQ=", "QQ===", "+/8=", "SGVsbG8!", "SGVs bG8=", "SGVs=G8=", "SGVsbG8\n"];
        for (const bad of invalidUrl) {
            expect(() => stableBase64.decodeURLSafe(bad), `ref-url:${bad}`).toThrow();
            expect(() => decodeBase64(bad, "base64url"), `url:${bad}`).toThrow();
        }
    });

    it("encodeHex and decodeHex match @stablelib/hex bit-for-bit without Uint8Array.from copies", () => {
        const fromSpy = vi.spyOn(Uint8Array, "from");
        const bufferWriteSpy = vi.spyOn(Buffer.prototype, "write");
        try {
            const lengths = [0, 1, 2, 3, 6, 16, 32, 64, 255, 256, 4096];
            for (const len of lengths) {
                const bytes = new Uint8Array(len);
                for (let i = 0; i < len; i += 1) bytes[i] = (i * 53 + 9) & 0xff;
                const backing = new Uint8Array(len + 11);
                backing.set(bytes, 5);
                const sub = backing.subarray(5, 5 + len);

                for (const input of [bytes, sub]) {
                    const encoded = encodeHex(input);
                    expect(encoded).toBe(stableHex.encode(input));
                    const decoded = decodeHex(encoded);
                    expect(decoded).toEqual(bytes);
                    expect(decoded.buffer).toBeInstanceOf(ArrayBuffer);
                    expect(decoded.byteOffset).toBe(0);
                    expect(decoded.buffer.byteLength).toBe(len);
                    // Lowercase decode parity
                    expect(decodeHex(encoded.toLowerCase())).toEqual(bytes);
                }
            }
            // MAC format parity (uppercase encode, mixed-case decode, empty input)
            const macBytes = new Uint8Array([0x00, 0x1a, 0x2b, 0x3c, 0x4d, 0xff]);
            expect(encodeHex(macBytes, "mac")).toBe("00:1A:2B:3C:4D:FF");
            expect(decodeHex("00:1a:2B:3c:4d:ff", "mac")).toEqual(macBytes);
            expect(encodeHex(new Uint8Array(0), "mac")).toBe("");
            expect(decodeHex("", "mac")).toEqual(new Uint8Array(0));

            // Cost contract: 0 redundant Uint8Array.from copies & native Buffer.write path active on decodeHex
            expect(fromSpy).toHaveBeenCalledTimes(0);
            expect(bufferWriteSpy.mock.calls.length).toBeGreaterThan(0);
        } finally {
            fromSpy.mockRestore();
            bufferWriteSpy.mockRestore();
        }

        // Strict invalid hex rejection parity with @stablelib/hex
        const invalidHex = [
            "a",
            "abc",
            "4g",
            "g4",
            "  ",
            "0x",
            "+1",
            "-1",
            "00gg",
            "00g0",
            "000g",
            "ab\n\n",
            "00\u00e9\u00e9",
            "0\uff10",
        ];
        for (const bad of invalidHex) {
            expect(() => stableHex.decode(bad), `ref-hex:${bad}`).toThrow();
            expect(() => decodeHex(bad), `hex:${bad}`).toThrow();
        }
    });
});
