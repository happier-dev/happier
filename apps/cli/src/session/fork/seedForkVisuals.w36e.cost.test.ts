import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fastify from "fastify";
import { projectSessionAccessCapabilitiesV1 } from "@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1";
import { installAxiosFastifyAdapter } from "@/testkit/http/axiosAdapter";
import { resolveServerHttpBaseUrl } from "@/api/client/serverHttpBaseUrl";

const { applyReducedMessagesSpy } = vi.hoisted(() => ({
    applyReducedMessagesSpy: vi.fn(),
}));

vi.mock("@happier-dev/session-core", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@happier-dev/session-core")>();
    return {
        ...actual,
        applyReducedMessages: ((...args: Parameters<typeof actual.applyReducedMessages>) => {
            applyReducedMessagesSpy(...args);
            return actual.applyReducedMessages(...args);
        }) as typeof actual.applyReducedMessages,
    };
});

import { seedForkVisualCopies } from "./seedForkVisuals";

function rawSession(id: string, seq: number) {
    return {
        id, seq, createdAt: 1, updatedAt: 1, active: false, activeAt: 1,
        encryptionMode: "plain", metadata: "{}", metadataVersion: 1, dataEncryptionKey: null,
        agentState: null, agentStateVersion: 0,
        effectiveAccess: {
            v: 1,
            level: "owner",
            sources: [{ kind: "owner" }],
            capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }),
        },
        responsibleAccountId: null,
        responsibleAccount: null,
    };
}

describe("W36-E seedForkVisualCopies O(M) batched transcript reduction cost contract", () => {
    let app = fastify();
    let restore = () => {};

    beforeEach(() => {
        applyReducedMessagesSpy.mockClear();
        app = fastify();
        restore = installAxiosFastifyAdapter({ app, origin: new URL(resolveServerHttpBaseUrl()).origin });
        vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({
            features: { sessions: { enabled: true, board: { enabled: false } }, sharing: { session: { enabled: true } } },
            capabilities: {},
        })));
    });

    afterEach(async () => {
        restore();
        vi.restoreAllMocks();
        await app.close();
    });

    it("batches transcript reduction instead of calling applyReducedMessages once per message across 200 messages", async () => {
        const MESSAGE_COUNT = 200;
        app.get("/v2/sessions/:id", async (request) => {
            const id = (request.params as { id: string }).id;
            return { session: rawSession(id, MESSAGE_COUNT) };
        });
        app.get("/v1/sessions/parent/messages", async () => ({
            messages: Array.from({ length: MESSAGE_COUNT }, (_, index) => ({
                id: `msg-${index + 1}`,
                seq: index + 1,
                createdAt: index + 1,
                content: {
                    t: "plain",
                    v: { role: "user", content: { type: "text", text: `Message ${index + 1}` } },
                },
            })),
            hasMore: false,
            nextAfterSeq: null,
        }));

        const copies = await seedForkVisualCopies({
            credentials: { token: "token", encryption: null },
            sourceSessionId: "parent",
            cutoffSeqInclusive: MESSAGE_COUNT,
            childSessionId: "child",
            accountEncryptionMode: "plain",
        });

        expect(copies).toEqual([]);
        // On HEAD, applyReducedMessages is called once per message (200 calls -> O(M^2) dict cloning).
        // Batched reduction calls applyReducedMessages once per segment (<= 2 calls).
        expect(applyReducedMessagesSpy.mock.calls.length).toBeLessThanOrEqual(2);
    });
});
