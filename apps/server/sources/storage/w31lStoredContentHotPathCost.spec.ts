import { afterEach, describe, expect, it, vi } from "vitest";
import { WORKFLOW_RUN_CIPHERTEXT_PREFIX } from "@happier-dev/protocol/workflows/workflowStoredContentV1";

import {
    decodeStoredContent,
    decodeStoredText,
    encodeStoredContent,
    encodeStoredText,
    readStoredTextByteLength,
} from "./storedContent";
import {
    decodeMachineStoredContent,
    decodeSessionStoredContent,
    encodeMachineStoredContent,
    encodeSessionStoredContent,
    withMachineContentSelect,
    withSessionContentSelect,
} from "./sessionMachineStoredContent";
import {
    decodeStoredSessionMessage,
    decodeStoredSessionMessages,
    encodeSessionMessageContentForStorage,
} from "./sessionMessageContent";

describe("W31-L stored content, session/machine codec, and message codec V8 hot-path cost contracts", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("avoids JSON.parse and JSON.stringify on canonical encrypted text decode/encode fast paths", () => {
        const canonicalValue = '{"t":"encrypted","c":"AAECAwQ="}';
        const workflowValue = `{"t":"encrypted","c":"${WORKFLOW_RUN_CIPHERTEXT_PREFIX}AAECAwQ="}`;
        const bytes = new Uint8Array([0, 1, 2, 3, 4]);

        const parseSpy = vi.spyOn(JSON, "parse");
        const stringifySpy = vi.spyOn(JSON, "stringify");

        const encodedCanonical = encodeStoredText(canonicalValue);
        expect(encodedCanonical).toEqual({ value: '{"t":"encrypted","c":""}', bytes });
        expect(decodeStoredText(encodedCanonical.value, encodedCanonical.bytes)).toBe(canonicalValue);
        expect(readStoredTextByteLength(encodedCanonical.value, null, bytes.byteLength)).toBe(Buffer.byteLength(canonicalValue));

        const encodedWorkflow = encodeStoredText(workflowValue);
        expect(encodedWorkflow).toEqual({
            value: `{"t":"encrypted","c":"${WORKFLOW_RUN_CIPHERTEXT_PREFIX}"}`,
            bytes,
        });
        expect(decodeStoredText(encodedWorkflow.value, encodedWorkflow.bytes)).toBe(workflowValue);
        expect(readStoredTextByteLength(encodedWorkflow.value, null, bytes.byteLength)).toBe(Buffer.byteLength(workflowValue));

        expect(parseSpy).toHaveBeenCalledTimes(0);
        expect(stringifySpy).toHaveBeenCalledTimes(0);

        // Non-canonical key order, extra envelope fields, and plaintext still preserve exact semantics.
        const extraField = '{"t":"encrypted","c":"AAECAwQ=","binding":"ctx"}';
        const encodedExtra = encodeStoredText(extraField);
        expect(encodedExtra.bytes).toEqual(bytes);
        expect(decodeStoredText(encodedExtra.value, encodedExtra.bytes)).toBe(extraField);

        const nonCanonicalWhitespace = '{ "t":"encrypted", "c":"AAECAwQ=" }';
        expect(encodeStoredText(nonCanonicalWhitespace)).toEqual({ value: nonCanonicalWhitespace, bytes: null });

        const plain = '{"t":"plain","v":"hello"}';
        expect(encodeStoredText(plain)).toEqual({ value: plain, bytes: null });
    });

    it("encodes canonical encrypted message content without allocating Object.keys arrays", () => {
        const keysSpy = vi.spyOn(Object, "keys");
        const content = { t: "encrypted" as const, c: "AAECAwQ=" };

        const stored = encodeStoredContent(content);
        expect(stored).toEqual({ content: null, contentBytes: new Uint8Array([0, 1, 2, 3, 4]) });
        expect(decodeStoredContent(stored)).toEqual(content);
        expect(keysSpy).toHaveBeenCalledTimes(0);

        // Extra fields still preserve the envelope shell faithfully.
        const withExtra = { t: "encrypted" as const, c: "AAECAwQ=", binding: "b1" };
        const storedExtra = encodeStoredContent(withExtra);
        expect(storedExtra).toEqual({
            content: { t: "encrypted", c: "", binding: "b1" },
            contentBytes: new Uint8Array([0, 1, 2, 3, 4]),
        });
        expect(decodeStoredContent(storedExtra)).toEqual(withExtra);
    });

    it("decodes Session and Machine rows without redundant getter reads or JSON parse/stringify churn", () => {
        const parseSpy = vi.spyOn(JSON, "parse");
        const stringifySpy = vi.spyOn(JSON, "stringify");
        let metadataReads = 0;
        let agentStateReads = 0;

        const sessionRow = {
            id: "sess_1",
            get metadata() {
                metadataReads += 1;
                return '{"t":"encrypted","c":""}';
            },
            metadataBytes: new Uint8Array([0, 1, 2]),
            get agentState() {
                agentStateReads += 1;
                return "legacy-plain-state";
            },
            agentStateBytes: null as Uint8Array | null,
        };

        const decoded = decodeSessionStoredContent(sessionRow);
        expect(decoded).toEqual({
            id: "sess_1",
            metadata: '{"t":"encrypted","c":"AAEC"}',
            agentState: "legacy-plain-state",
        });
        expect("metadataBytes" in decoded).toBe(false);
        expect("agentStateBytes" in decoded).toBe(false);
        expect(parseSpy).toHaveBeenCalledTimes(0);
        expect(stringifySpy).toHaveBeenCalledTimes(0);
        // Each property must only be read once during object projection, not re-read in a secondary loop.
        expect(metadataReads).toBe(1);
        expect(agentStateReads).toBe(1);

        // Machine codec and select helpers keep exact parity.
        expect(withSessionContentSelect({ id: true, metadata: true, agentState: true })).toEqual({
            id: true,
            metadata: true,
            metadataBytes: true,
            agentState: true,
            agentStateBytes: true,
        });
        expect(withMachineContentSelect({ id: true, metadata: true, daemonState: false })).toEqual({
            id: true,
            metadata: true,
            metadataBytes: true,
            daemonState: false,
        });

        const encodedSession = encodeSessionStoredContent({
            metadata: '{"t":"encrypted","c":"AAEC"}',
            agentState: "AAEC",
        });
        expect(encodedSession).toEqual({
            metadata: '{"t":"encrypted","c":""}',
            metadataBytes: new Uint8Array([0, 1, 2]),
            agentState: "",
            agentStateBytes: new Uint8Array([0, 1, 2]),
        });
        expect(decodeSessionStoredContent(encodedSession)).toEqual({
            metadata: '{"t":"encrypted","c":"AAEC"}',
            agentState: "AAEC",
        });

        const encodedMachine = encodeMachineStoredContent({
            metadata: '{"t":"encrypted","c":"AAEC"}',
            daemonState: null,
        });
        expect(decodeMachineStoredContent(encodedMachine)).toEqual({
            metadata: '{"t":"encrypted","c":"AAEC"}',
            daemonState: null,
        });
    });

    it("decodes SessionMessage batches cleanly with exact wire parity and fail-closed null check", () => {
        const stored = encodeSessionMessageContentForStorage({ t: "encrypted", c: "AAECAw==" });
        const rows = Array.from({ length: 10 }, (_, index) => ({
            id: `msg_${index}`,
            seq: index + 1,
            content: stored.content,
            contentBytes: stored.contentBytes,
        }));

        const decoded = decodeStoredSessionMessages(rows);
        expect(decoded).toHaveLength(10);
        for (let i = 0; i < 10; i += 1) {
            expect(decoded[i]).toEqual({
                id: `msg_${i}`,
                seq: i + 1,
                content: { t: "encrypted", c: "AAECAw==" },
            });
            expect("contentBytes" in decoded[i]!).toBe(false);
        }
        expect(decodeStoredSessionMessage(null)).toBeNull();
        expect(() => decodeStoredSessionMessage({ id: "bad", content: null, contentBytes: null })).toThrow();
    });
});
