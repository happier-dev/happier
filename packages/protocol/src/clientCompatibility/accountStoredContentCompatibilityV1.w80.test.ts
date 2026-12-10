import { describe, expect, it, vi } from "vitest";
import {
    ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER,
    AccountStoredContentCompatibilityDeclarationV1Schema,
    parseAccountStoredContentCompatibilityHttpHeadersV1,
} from "./accountStoredContentCompatibilityV1";

describe("W80 parseAccountStoredContentCompatibilityHttpHeadersV1 fast path", () => {
    it("parses valid/missing/malformed headers identically with 0 Zod safeParse calls", () => {
        const spy = vi.spyOn(AccountStoredContentCompatibilityDeclarationV1Schema, "safeParse");
        try {
            expect(parseAccountStoredContentCompatibilityHttpHeadersV1({})).toEqual({ status: "missing" });
            expect(parseAccountStoredContentCompatibilityHttpHeadersV1({
                authorization: "Bearer abc",
                "content-type": "application/json",
                [ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER]: "4",
            })).toEqual({ status: "valid", declaration: { v: 1, protocolVersion: 4 } });
            expect(parseAccountStoredContentCompatibilityHttpHeadersV1({
                "X-Happier-Account-Stored-Content-Protocol": "3",
            })).toEqual({ status: "valid", declaration: { v: 1, protocolVersion: 3 } });
            expect(parseAccountStoredContentCompatibilityHttpHeadersV1({
                [ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER]: "0",
            })).toEqual({ status: "malformed" });
            expect(parseAccountStoredContentCompatibilityHttpHeadersV1({
                [ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER]: "01",
            })).toEqual({ status: "malformed" });
            expect(parseAccountStoredContentCompatibilityHttpHeadersV1({
                [ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER]: "3, 4",
            })).toEqual({ status: "malformed" });
            expect(parseAccountStoredContentCompatibilityHttpHeadersV1({
                [ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER]: "9999999999999999999999",
            })).toEqual({ status: "malformed" });
            expect(parseAccountStoredContentCompatibilityHttpHeadersV1({
                [ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER]: "3",
                "X-Happier-Account-Stored-Content-Protocol": "3",
            })).toEqual({ status: "malformed" });
            expect(spy).toHaveBeenCalledTimes(0);
        } finally {
            spy.mockRestore();
        }
    });
});
