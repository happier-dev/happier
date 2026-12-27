import { describe, expect, it } from "vitest";

import {
    isSafeLocalServiceHeaderField,
    isSafeLocalServiceRequestTarget,
} from "@happier-dev/peer-mediation/localServices/preview/requestTarget";
import { readLocalServiceRequestTarget } from "./requestTarget";

describe("local service request target", () => {
    it("drops every spelling of the token field while retaining empty fields and lookalikes", () => {
        expect(readLocalServiceRequestTarget(
            "/a%23b%3fc?&%70ublicToken=one&flag&publicToken=two&publicToken&publicToken%5B%5D=app&?publicToken=app&%",
            "publicToken",
        )).toMatchObject({ path: "/a%23b%3fc", search: "?&flag&publicToken%5B%5D=app&?publicToken=app&%" });
        expect(readLocalServiceRequestTarget("/a?", "publicToken").search).toBe("?");
        expect(readLocalServiceRequestTarget("/a?publicToken", "publicToken").search).toBe("");
        expect(readLocalServiceRequestTarget("/a?publicToken&", "publicToken").search).toBe("?");
    });

    it("slices the public prefix without rewriting the absolute-form application's path", () => {
        expect(readLocalServiceRequestTarget(
            "http://preview.example/v1/local-services/%70ublic/share%5f1//a%2F?x=%20", "publicToken", "detect",
        )).toEqual({ encodedExposureId: "share%5f1", path: "//a%2F", search: "?x=%20" });
        expect(readLocalServiceRequestTarget("/v1/local-services/public/share_1", "publicToken", "matched"))
            .toMatchObject({ path: "/", search: "" });
    });

    it("rejects request targets and header fields that could split the wire framing", () => {
        expect(isSafeLocalServiceRequestTarget("/ok?a=b")).toBe(true);
        expect(isSafeLocalServiceRequestTarget("no-leading-slash")).toBe(false);
        expect(isSafeLocalServiceRequestTarget("/has space")).toBe(false);
        expect(isSafeLocalServiceRequestTarget("/has\rcr")).toBe(false);
        expect(isSafeLocalServiceRequestTarget("/has\nlf")).toBe(false);
        expect(isSafeLocalServiceRequestTarget("/has\u0000nul")).toBe(false);
        expect(isSafeLocalServiceRequestTarget("/has\u007fdel")).toBe(false);

        expect(isSafeLocalServiceHeaderField("bytes=0-3")).toBe(true);
        // Spaces and tabs are legal inside a header value; only the framing bytes are not.
        expect(isSafeLocalServiceHeaderField("has\ttab")).toBe(true);
        expect(isSafeLocalServiceHeaderField("has space")).toBe(true);
        expect(isSafeLocalServiceHeaderField("a\r\nX-Injected: yes")).toBe(false);
        expect(isSafeLocalServiceHeaderField("a\nX-Injected: yes")).toBe(false);
        expect(isSafeLocalServiceHeaderField("a\rX-Injected: yes")).toBe(false);
        expect(isSafeLocalServiceHeaderField("a\u0000b")).toBe(false);
    });
});
